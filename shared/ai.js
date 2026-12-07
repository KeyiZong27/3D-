import { BTN, TICK_RATE, COUNTDOWN_TICKS, DT } from './constants.js';
import { CONFIG, magnetPower } from './config.js';
import { BODY } from './characters.js';
import { boxOf, blocked } from './world.js';
import { aimAt, eyeOf, chestOf } from './aim.js';
import { isFinal } from './destructibles.js';
import { CITY } from './city.js';

const CELL = 1;
const INFLATE = 0.45;
const TURN_RATE = 7;
const REPLAN_TICKS = 20;
const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ticks = (seconds) => Math.round(seconds * TICK_RATE);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Walkability grid plus a breadth-first distance field towards one goal.
class Nav {
  constructor(match) {
    this.match = match;
    this.size = Math.ceil((match.half * 2) / CELL);
    this.version = -1;
    this.walls = new Uint8Array(this.size * this.size);
    this.field = new Int32Array(this.size * this.size);
  }

  index(x) {
    return Math.min(this.size - 1, Math.max(0, Math.floor((x + this.match.half) / CELL)));
  }

  centre(i) {
    return (i + 0.5) * CELL - this.match.half;
  }

  free(cx, cz) {
    return cx >= 0 && cz >= 0 && cx < this.size && cz < this.size && !this.walls[cz * this.size + cx];
  }

  refresh() {
    if (this.version === this.match.navVersion) return false;
    this.version = this.match.navVersion;
    this.walls.fill(0);
    for (const dest of this.match.destructibles) {
      for (const part of dest.parts) {
        if (!part.solid) continue;
        const b = boxOf(dest, part);
        // Only things a fighter cannot simply walk under or step onto.
        if (b.y1 < 0.3 || b.y0 > BODY.height) continue;
        for (let cz = this.index(b.z0 - INFLATE); cz <= this.index(b.z1 + INFLATE); cz++) {
          for (let cx = this.index(b.x0 - INFLATE); cx <= this.index(b.x1 + INFLATE); cx++) this.walls[cz * this.size + cx] = 1;
        }
      }
    }
    return true;
  }

  nearestFree(cx, cz) {
    for (let r = 0; r < 6; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) === r && this.free(cx + dx, cz + dz)) return [cx + dx, cz + dz];
        }
      }
    }
    return null;
  }

  flood(x, z) {
    this.field.fill(-1);
    const start = this.nearestFree(this.index(x), this.index(z));
    if (!start) return;
    const queue = [start];
    this.field[start[1] * this.size + start[0]] = 0;
    for (let head = 0; head < queue.length; head++) {
      const [cx, cz] = queue[head];
      const d = this.field[cz * this.size + cx];
      for (let n = 0; n < 4; n++) {
        const nx = cx + NEIGHBOURS[n][0];
        const nz = cz + NEIGHBOURS[n][1];
        if (!this.free(nx, nz) || this.field[nz * this.size + nx] >= 0) continue;
        this.field[nz * this.size + nx] = d + 1;
        queue.push([nx, nz]);
      }
    }
  }

  // Next point to walk to from (x, z) along the flooded field, or null when there is no route.
  next(x, z, y = 0) {
    let cx = this.index(x);
    let cz = this.index(z);
    if (!this.free(cx, cz)) {
      // Standing in a cell the grid treats as wall (hugging one, or at the foot of a stair):
      // head for a reachable open cell, preferring ones closer to the goal. "Reachable" matters,
      // or the nearest open cell may be the one on the far side of the wall.
      let best = null;
      for (let dz = -3; dz <= 3; dz++) {
        for (let dx = -3; dx <= 3; dx++) {
          const d = this.free(cx + dx, cz + dz) ? this.field[(cz + dz) * this.size + cx + dx] : -1;
          if (d < 0 || (best && d + Math.hypot(dx, dz) >= best.score)) continue;
          const spot = { x: this.centre(cx + dx), z: this.centre(cz + dz) };
          if (blocked(this.match, { x, y: y + 0.9, z }, { x: spot.x, y: y + 0.9, z: spot.z })) continue;
          best = { ...spot, score: d + Math.hypot(dx, dz) };
        }
      }
      return best;
    }
    let best = this.field[cz * this.size + cx];
    if (best < 0) return null;
    let pick = null;
    for (const [dx, dz] of NEIGHBOURS) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (!this.free(nx, nz) || (dx && dz && !(this.free(cx + dx, cz) && this.free(cx, cz + dz)))) continue;
      const d = this.field[nz * this.size + nx];
      if (d >= 0 && d < best) { best = d; pick = [nx, nz]; }
    }
    if (!pick) return null;
    [cx, cz] = pick;
    return { x: this.centre(cx), z: this.centre(cz) };
  }
}

// Computer fighter. It only produces the same input a human client sends, so it is bound by the
// same sight, mana, cooldown and guard-break rules as everyone else.
export class Bot {
  constructor(match, slot) {
    this.match = match;
    this.me = match.players[slot];
    this.nav = new Nav(match);
    this.rand = mulberry32(977 + slot * 131);
    this.yaw = this.me.yaw;
    this.pitch = 0;
    this.goal = null;
    this.planAt = -Infinity;
    this.strafe = 1;
    this.strafeAt = 0;
    this.lastTap = 0;
    this.recovering = false;
    this.cover = null;
    this.coverAt = -Infinity;
    this.guardUntil = 0;
    this.threatSeen = false;
    this.siphonUntil = 0;
    this.stuck = { x: this.me.x, z: this.me.z, at: 0 };
    this.sidestepUntil = 0;
    this.wobble = { x: 0, z: 0 };
    this.wobbleAt = -Infinity;
  }

  slotOf(skill) {
    return this.me.loadout.actives.indexOf(skill);
  }

  ready(skill, mana) {
    const slot = this.slotOf(skill);
    return slot >= 0 && this.me.cd[slot] === 0 && this.me.mp >= mana;
  }

  think() {
    const { match, me } = this;
    const idle = { f: 0, s: 0, yaw: this.yaw, pitch: this.pitch, btn: 0 };
    if (match.tick <= COUNTDOWN_TICKS || me.hp <= 0) return idle;
    const foe = match.enemies(me).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
    if (!foe) return idle;

    const dist = Math.hypot(foe.x - me.x, foe.z - me.z);
    const sees = !blocked(match, eyeOf(me), chestOf(foe));
    const want = { move: null, look: chestOf(foe), btn: 0, tap: 0 };

    if (me.hp < 40 && me.mp > 15) this.recovering = true;
    if (me.hp > 75 || me.mp < 4) this.recovering = false;
    const cornered = sees && dist < 3.5;
    if (this.recovering && !cornered) this.recover(want, foe, sees, dist);
    else this.fight(want, foe, sees, dist);
    const stairs = this.stairRoute(foe);
    if (stairs) want.move = stairs;
    if (this.threatened(foe, dist) && !me.broken && me.balance > CONFIG.balanceToReraise) {
      want.btn = BTN.BLOCK | (want.btn & BTN.HEAL);
      want.tap = 0;
    }
    return this.drive(want);
  }

  // ---- behaviours ---------------------------------------------------------------------------

  fight(want, foe, sees, dist) {
    const { match, me } = this;
    const ranged = this.ready('bolt', CONFIG.bolt.cost + 8) || (this.slotOf('bolt') >= 0 && me.mp > 30);
    const keep = ranged ? 7.5 : 1.2;
    if (!sees || dist > keep + (ranged ? 1.5 : 0.1)) want.move = this.route(foe);
    else if (dist < keep - 2.5) want.move = { x: me.x - (foe.x - me.x), z: me.z - (foe.z - me.z) };
    if (sees && ranged && dist <= keep + 1.5) want.strafe = true;

    if (sees && dist < 1.9) want.btn |= BTN.MELEE;

    if (this.slotOf('siphon') >= 0) {
      if (me.siphon && match.tick < this.siphonUntil) {
        want.btn = SKILL(this.slotOf('siphon'));
        want.move = dist > 1.6 ? foe : null;
        return;
      }
      if (sees && dist < CONFIG.siphon.range - 0.4 && foe.mp > 20 && me.mp < 85 && this.ready('siphon', CONFIG.siphon.cost)) {
        this.siphonUntil = match.tick + ticks(CONFIG.siphon.windup + 1.2);
        want.tap = SKILL(this.slotOf('siphon'));
        return;
      }
    }

    if (this.slotOf('magnet') >= 0 && this.useMagnets(want, foe, sees, dist)) return;
    if (this.slotOf('swap') >= 0 && this.useSwap(want, foe, sees, dist)) return;

    if (sees && dist > 2.2 && this.ready('bolt', CONFIG.bolt.cost)) {
      const lead = dist / CONFIG.bolt.speed;
      // Re-rolled aim wobble keeps long-range fire dodgeable.
      if (match.tick - this.wobbleAt > ticks(0.5)) {
        this.wobbleAt = match.tick;
        this.wobble = { x: (this.rand() - 0.5) * 0.9, z: (this.rand() - 0.5) * 0.9 };
      }
      want.look = { x: foe.x + foe.vx * lead + this.wobble.x, y: chestOf(foe).y, z: foe.z + foe.vz * lead + this.wobble.z };
      if (this.aimError(want.look) < 0.06 && this.lineClear(want.look)) want.tap = SKILL(this.slotOf('bolt'));
    }
  }

  // Bolts hit anyone, so hold fire while a teammate stands in the line of the shot.
  lineClear(point) {
    const { match, me } = this;
    const dx = point.x - me.x;
    const dz = point.z - me.z;
    const len = Math.hypot(dx, dz) || 1;
    return match.players.every((o) => {
      if (o === me || o.team !== me.team || o.hp <= 0) return true;
      const along = ((o.x - me.x) * dx + (o.z - me.z) * dz) / len;
      const aside = Math.abs((o.x - me.x) * dz - (o.z - me.z) * dx) / len;
      return along < 0 || along > len || aside > 0.8;
    });
  }

  // Drop one ball either side of the enemy, let the pair charge, and trigger while they stand between.
  useMagnets(want, foe, sees, dist) {
    const { match, me } = this;
    const cfg = CONFIG.magnet;
    const mag = me.mag;
    if (mag.converging || me.cd[this.slotOf('magnet')] > 0) return false;
    const balls = mag.balls.filter(Boolean);
    if (balls.length === 2) {
      const mid = { x: (balls[0].x + balls[1].x) / 2, z: (balls[0].z + balls[1].z) / 2 };
      const seconds = (match.tick - mag.chargeStart) / TICK_RATE;
      const within = (who, factor) => Math.hypot(who.x - mid.x, who.z - mid.z) < magnetPower(seconds).radius * factor;
      // The blast spares nobody, so hold it while the bot or a teammate stands too close.
      const safe = match.players.every((o) => o.team !== me.team || o.hp <= 0 || !within(o, 1.3));
      if (safe && ((within(foe, 0.8) && seconds > 1.2) || seconds > 10)) want.tap = SKILL(this.slotOf('magnet'));
      return false;
    }
    if (!sees || dist < 3 || dist > 13 || me.mp < cfg.cost * 2 + 10) return false;
    const side = balls.length === 0 ? 1 : -1;
    const nx = -(foe.z - me.z) / dist;
    const nz = (foe.x - me.x) / dist;
    const spot = { x: foe.x + nx * 2.2 * side, y: 0, z: foe.z + nz * 2.2 * side };
    if (Math.abs(spot.x) > match.half - 0.5 || Math.abs(spot.z) > match.half - 0.5 || blocked(match, eyeOf(me), { ...spot, y: 0.3 })) return false;
    want.look = spot;
    want.strafe = true;
    if (this.aimError(spot) < 0.05) want.tap = SKILL(this.slotOf('magnet'));
    return true;
  }

  // Escape hatch: when hurt and pressed, trade places with a crate far from the enemy.
  useSwap(want, foe, sees, dist) {
    const { match, me } = this;
    if (me.hp > 45 || dist > 5 || !this.ready('swap', CONFIG.swap.cost)) return false;
    let best = null;
    for (const dest of match.destructibles) {
      if (dest.kind !== 'crate' || isFinal(dest, dest.parts[0])) continue;
      const away = Math.hypot(dest.x - foe.x, dest.z - foe.z);
      if (away < 7 || !match.swapValid(me, { kind: 'crate', dest })) continue;
      if (!best || away > best.away) best = { dest, away };
    }
    if (!best) return false;
    want.look = { x: best.dest.x, y: best.dest.y + best.dest.size[1] * 0.6, z: best.dest.z };
    const target = match.swapTarget(me);
    if (target?.dest === best.dest) want.tap = SKILL(this.slotOf('swap'));
    return true;
  }

  // Under pressure: break line of sight, then heal.
  recover(want, foe, sees, dist) {
    const { match } = this;
    if (match.tick - this.coverAt > ticks(1)) {
      this.coverAt = match.tick;
      this.cover = this.findCover(foe);
    }
    if (!sees || dist > 15) {
      want.btn = BTN.HEAL;
      return;
    }
    if (this.cover) want.move = this.route(this.cover);
    else this.fight(want, foe, sees, dist);
  }

  findCover(foe) {
    const { match, me, nav } = this;
    nav.refresh();
    const foeEye = eyeOf(foe);
    let best = null;
    const cx = nav.index(me.x);
    const cz = nav.index(me.z);
    for (let dz = -10; dz <= 10; dz++) {
      for (let dx = -10; dx <= 10; dx++) {
        if (!nav.free(cx + dx, cz + dz)) continue;
        const spot = { x: nav.centre(cx + dx), z: nav.centre(cz + dz) };
        if (!blocked(match, { x: spot.x, y: BODY.eye, z: spot.z }, foeEye)) continue;
        const score = Math.hypot(spot.x - me.x, spot.z - me.z) + (Math.hypot(spot.x - foe.x, spot.z - foe.z) < 5 ? 8 : 0);
        if (!best || score < best.score) best = { ...spot, score };
      }
    }
    return best;
  }

  threatened(foe, dist) {
    const { match, me } = this;
    const cfg = CONFIG.melee;
    let threat = false;
    if (foe.melee && dist < 2.4 && foe.melee.t < ticks(cfg.startup + cfg.active)) {
      threat = Math.sin(foe.yaw) * (me.x - foe.x) + Math.cos(foe.yaw) * (me.z - foe.z) > 0;
    }
    for (const bolt of match.bolts) {
      const dx = me.x - bolt.x;
      const dz = me.z - bolt.z;
      const range = Math.hypot(dx, dz);
      if (range < 6 && (bolt.dir.x * dx + bolt.dir.z * dz) / (range || 1) > 0.97) threat = true;
    }
    // Decide once per threat whether this one gets blocked, so the bot is beatable.
    if (threat && !this.threatSeen && this.rand() < 0.65) this.guardUntil = match.tick + ticks(0.45);
    this.threatSeen = threat;
    return match.tick < this.guardUntil;
  }

  // The walk grid is flat, so changing storeys inside a city building is handled here: every
  // house has the same stairwell (local x -5.3..-3.3, flights rising from z=-4 to z=+4).
  stairRoute(foe) {
    const { match, me } = this;
    const fh = CITY.floorHeight;
    const level = (p) => Math.floor((p.y + 0.05) / fh);
    const houseOf = (p) => match.destructibles.find((d) => d.kind === 'house' && Math.abs(p.x - d.x) < 6.2 && Math.abs(p.z - d.z) < 6.2);
    // Anyone off the ground inside a footprint is upstairs or on a flight.
    const mine = me.y > 0.3 ? houseOf(me) : null;
    const theirs = foe.y > 0.3 ? houseOf(foe) : null;
    const goalY = theirs ? level(foe) * fh : 0;
    const down = mine && (mine !== theirs || me.y > goalY + 0.3);
    const house = down ? mine : theirs;
    if (!house || (!down && me.y >= goalY - 0.3)) {
      // Nothing to climb. If standing at the foot of a stair, step clear of the treads first so
      // the flat route does not drag the fighter back up them.
      const here = me.y < 0.9 ? houseOf(me) : null;
      if (!here) return null;
      const atFoot = (me.x - here.x) * here.front < -3.2 && (me.z - here.z) * here.front < -3.4;
      return atFoot ? { x: here.x - 1.5 * here.front, z: here.z - 4.8 * here.front } : null;
    }
    const world = (lx, lz) => ({ x: house.x + lx * house.front, z: house.z + lz * house.front });
    const lx = (me.x - house.x) * house.front;
    const lz = (me.z - house.z) * house.front;
    const inWell = lx > -5.3 && lx < -3.3;
    // Down: the flights are stacked, so the way down starts at the far (top) end of the well.
    if (down) {
      const onFloor = me.y < level(me) * fh + 0.3;
      if (!onFloor || (inWell && lz >= 4)) return world(-4.3, -5);
      if (lx < -3.3) return world(-2.6, -5);
      return lz < 4.5 ? world(-2.6, 5) : world(-4.3, 5);
    }
    if (!houseOf(me)) return this.route(world(-2.6, -5));
    const climbing = me.y - level(me) * fh > 0.1;
    if (inWell && (lz < -4 || (climbing && lz < 4.2))) return world(-4.3, 5);
    if (inWell && lz > 4) return world(-2.6, 5);
    return lz > -4.5 ? world(-2.6, -5) : world(-4.3, -5);
  }

  // ---- steering and aiming ------------------------------------------------------------------

  route(goal) {
    const { match, me, nav } = this;
    const direct = [-0.3, 0.3].every((off) => {
      const len = Math.hypot(goal.x - me.x, goal.z - me.z) || 1;
      const ox = (-(goal.z - me.z) / len) * off;
      const oz = ((goal.x - me.x) / len) * off;
      return !blocked(match, { x: me.x + ox, y: me.y + 0.9, z: me.z + oz }, { x: goal.x + ox, y: me.y + 0.9, z: goal.z + oz });
    });
    if (direct) return goal;
    const moved = !this.goal || Math.hypot(goal.x - this.goal.x, goal.z - this.goal.z) > 1;
    if (nav.refresh() || moved || match.tick - this.planAt > REPLAN_TICKS) {
      this.goal = { x: goal.x, z: goal.z };
      this.planAt = match.tick;
      nav.flood(goal.x, goal.z);
    }
    return nav.next(me.x, me.z, me.y) ?? goal;
  }

  aimError(point) {
    const want = aimAt(this.me, point);
    return Math.hypot(wrap(want.yaw - this.yaw), want.pitch - this.pitch);
  }

  drive(want) {
    const { match, me } = this;
    const aim = aimAt(me, want.look);
    const limit = TURN_RATE * DT;
    this.yaw = wrap(this.yaw + Math.max(-limit, Math.min(limit, wrap(aim.yaw - this.yaw))));
    this.pitch += Math.max(-limit, Math.min(limit, aim.pitch - this.pitch));

    let dx = 0;
    let dz = 0;
    if (want.move) {
      dx = want.move.x - me.x;
      dz = want.move.z - me.z;
    }
    if (match.tick - this.strafeAt > ticks(0.9 + this.rand() * 0.8)) {
      this.strafe = -this.strafe;
      this.strafeAt = match.tick;
    }
    let len = Math.hypot(dx, dz);
    if (len > 0.15) { dx /= len; dz /= len; } else { dx = 0; dz = 0; }
    if (want.strafe || match.tick < this.sidestepUntil) {
      dx += -Math.cos(this.yaw) * this.strafe;
      dz += Math.sin(this.yaw) * this.strafe;
    }
    len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const f = dx * Math.sin(this.yaw) + dz * Math.cos(this.yaw);
    const s = -dx * Math.cos(this.yaw) + dz * Math.sin(this.yaw);

    let btn = want.btn;
    // Taps need a released tick in between to register as fresh presses.
    if (want.tap && !(this.lastTap & want.tap)) {
      btn |= want.tap;
      this.lastTap = want.tap;
    } else {
      this.lastTap = 0;
    }

    // Wedged against something while trying to move: sidestep and hop.
    if (match.tick - this.stuck.at > ticks(0.8)) {
      const wedged = want.move && Math.hypot(me.x - this.stuck.x, me.z - this.stuck.z) < 0.25;
      this.stuck = { x: me.x, z: me.z, at: match.tick };
      if (wedged) {
        this.sidestepUntil = match.tick + ticks(0.5);
        btn |= BTN.JUMP;
      }
    }
    return { f, s, yaw: this.yaw, pitch: this.pitch, btn };
  }
}

function SKILL(slot) {
  return slot === 0 ? BTN.SKILL1 : BTN.SKILL2;
}
