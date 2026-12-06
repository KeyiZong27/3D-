import { DT, TICK_RATE, COUNTDOWN_TICKS, GRAVITY, BTN, MAX_PITCH } from './constants.js';
import { CONFIG, magnetPower } from './config.js';
import { BODY, hurtboxHit } from './characters.js';
import { STAGES } from './stages.js';
import { damagePart, isFinal } from './destructibles.js';
import { boxOf, bodyBox, segmentBox, blocked, raycast, boxFree, pointInSolid, supportHeight } from './world.js';
import { CAMERA, aimDir, eyeOf, chestOf, cameraRay } from './aim.js';

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const round = (v) => Math.round(v * 1000) / 1000;
const ticks = (seconds) => Math.round(seconds * TICK_RATE);
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const TOP_TOLERANCE = 0.05;
const AIM_RANGE = 60;
const SKILL_BUTTONS = [BTN.SKILL1, BTN.SKILL2];

export class Match {
  // entrants: [{ team, loadout }] in slot order; slots of the same team are contiguous.
  constructor({ stageId, entrants }) {
    const stage = STAGES[stageId];
    this.stageId = stageId;
    this.half = stage.half;
    this.destructibles = stage.build();
    this.players = stage.spawns[entrants.length].map((spawn, slot) => ({
      slot,
      team: entrants[slot].team,
      loadout: entrants[slot].loadout,
      x: spawn.x, y: 0, z: spawn.z, prevY: 0, vx: 0, vy: 0, vz: 0,
      yaw: spawn.yaw, pitch: 0,
      hp: CONFIG.hp, mp: CONFIG.mp, balance: CONFIG.balance,
      grounded: true,
      input: { f: 0, s: 0, yaw: spawn.yaw, pitch: 0, btn: 0 },
      pressed: 0,
      melee: null, meleeCd: 0,
      dash: null, dashCd: 0,
      blocking: false, blockStart: 0, lastParry: -Infinity, broken: false, balanceWait: 0,
      heal: null, siphon: null, mark: null,
      cd: [0, 0],
      mag: { balls: [null, null], chargeStart: -1, converging: null },
      lastCombat: 0,
    }));
    this.bolts = [];
    this.nextBoltId = 1;
    this.tick = 0;
    this.over = false;
    this.winner = null;
    this.reason = null;
    this.events = [];
    this.dirtyParts = new Set();
    this.movedDests = new Set();
    // Bumped whenever walkable space changes, so path planners know to rebuild.
    this.navVersion = 0;
  }

  setInput(slot, input) {
    const p = this.players[slot];
    p.pressed |= input.btn & ~p.input.btn;
    p.input = input;
  }

  step() {
    if (this.over) return;
    this.tick++;
    if (this.tick <= COUNTDOWN_TICKS) {
      for (const p of this.players) {
        p.pressed = 0;
        p.yaw = p.input.yaw;
        p.pitch = clamp(p.input.pitch, -MAX_PITCH, MAX_PITCH);
      }
      return;
    }
    for (const p of this.players) this.updatePlayer(p);
    this.separatePlayers();
    for (const p of this.players) this.collideWorld(p);
    this.updateCrates();
    // Swings that were already in flight this step all land, so a double KO is a draw.
    for (const p of this.players.filter((o) => o.hp > 0)) this.resolveMelee(p);
    for (const p of this.players) if (p.hp > 0 && p.siphon) this.tickSiphon(p);
    for (const p of this.players) if (p.hp > 0 && p.mark) this.tickMark(p);
    for (const p of this.players) if (p.mag.converging) this.tickConverge(p);
    this.updateBolts();
    this.checkRoundEnd();
  }

  // ---- helpers -----------------------------------------------------------------------------

  has(p, passive) {
    return p.loadout.passive === passive;
  }

  cost(p, base) {
    return base * (this.has(p, 'eco') ? CONFIG.passives.eco.costFactor : 1);
  }

  enemies(p) {
    return this.players.filter((o) => o.team !== p.team && o.hp > 0);
  }

  emit(type, data = {}) {
    this.events.push({ type, ...data });
  }

  // What the fighter's crosshair rests on this tick.
  aim(p) {
    if (p.aimTick !== this.tick) {
      const { origin, dir } = cameraRay(p);
      const others = this.players.filter((o) => o !== p && o.hp > 0);
      p.aimHit = raycast(this, origin, dir, AIM_RANGE, { minDist: CAMERA.back, players: others });
      p.aimTick = this.tick;
    }
    return p.aimHit;
  }

  // ---- per-fighter update ------------------------------------------------------------------

  updatePlayer(p) {
    const pressed = p.pressed;
    p.pressed = 0;
    p.vx = 0;
    p.vz = 0;
    if (p.hp > 0) {
      const { btn } = p.input;
      p.yaw = p.input.yaw;
      p.pitch = clamp(p.input.pitch, -MAX_PITCH, MAX_PITCH);
      this.updateResources(p);
      if (p.meleeCd > 0) p.meleeCd--;
      for (let i = 0; i < p.cd.length; i++) if (p.cd[i] > 0) p.cd[i]--;
      if (p.melee && ++p.melee.t >= ticks(CONFIG.melee.interval)) p.melee = null;

      // Healing, blocking and siphoning are mutually exclusive; melee and skills end a heal.
      const guardUp = (btn & BTN.BLOCK) !== 0 && !p.broken;
      if (!guardUp) {
        p.loadout.actives.forEach((id, i) => {
          if (pressed & SKILL_BUTTONS[i]) this.castSkill(p, i, id);
          if (id === 'siphon' && p.siphon && !(btn & SKILL_BUTTONS[i])) this.stopSiphon(p);
        });
      }
      if (btn & BTN.MELEE && !p.melee && p.meleeCd <= 0) {
        p.melee = { t: 0, hit: new Set() };
        p.meleeCd = ticks(CONFIG.melee.interval);
        p.heal = null;
        this.stopSiphon(p);
      }
      const wasBlocking = p.blocking;
      p.blocking = guardUp && !p.melee;
      if (p.blocking) {
        if (!wasBlocking) p.blockStart = this.tick;
        p.heal = null;
        this.stopSiphon(p);
      }
      this.updateHeal(p, (btn & BTN.HEAL) !== 0);
      this.applyMovement(p, pressed);
    }
    if (!p.grounded) p.vy -= GRAVITY * DT;
    p.prevY = p.y;
    p.x = clamp(p.x + p.vx * DT, -this.half, this.half);
    p.z = clamp(p.z + p.vz * DT, -this.half, this.half);
    p.y += p.vy * DT;
  }

  updateResources(p) {
    if (!p.heal && !p.siphon) {
      const factor = this.has(p, 'eco') ? CONFIG.passives.eco.regenFactor : 1;
      p.mp = Math.min(CONFIG.mp, p.mp + CONFIG.mpRegen * factor * DT);
    }
    if (p.balanceWait > 0) p.balanceWait--;
    else p.balance = Math.min(CONFIG.balance, p.balance + CONFIG.balanceRegen * DT);
    if (p.broken && p.balance >= CONFIG.balanceToReraise) p.broken = false;
    const regen = CONFIG.passives.regen;
    if (this.has(p, 'regen') && this.tick - p.lastCombat >= ticks(regen.delay)) {
      p.hp = Math.min(CONFIG.hp, p.hp + regen.hpPerSec * DT);
    }
  }

  updateHeal(p, wanted) {
    if (!wanted || p.blocking || p.melee || p.siphon || p.hp >= CONFIG.hp || p.mp <= 0) {
      p.heal = null;
      return;
    }
    if (!p.heal) p.heal = { t: 0 };
    if (++p.heal.t <= ticks(CONFIG.heal.windup)) return;
    // Pay only for health actually restored.
    const mpPerHp = this.cost(p, CONFIG.heal.mpPerSec) / CONFIG.heal.hpPerSec;
    const amount = Math.min(CONFIG.heal.hpPerSec * DT, CONFIG.hp - p.hp, p.mp / mpPerHp);
    p.hp += amount;
    p.mp = Math.max(0, p.mp - amount * mpPerHp);
    if (p.mp < 1e-9) p.mp = 0;
  }

  applyMovement(p, pressed) {
    const m = CONFIG.move;
    // Sprinting only applies when nothing else is slowing the fighter down.
    const sprint = p.input.btn & BTN.SPRINT ? m.sprintFactor : 1;
    const factor = p.blocking ? m.blockFactor : p.melee ? m.meleeFactor : p.heal ? m.healFactor : p.siphon ? m.siphonFactor : sprint;
    const f = clamp(p.input.f, -1, 1);
    const s = clamp(p.input.s, -1, 1);
    const len = Math.hypot(f, s);
    const scale = (m.speed * factor) / Math.max(1, len);
    p.vx = (Math.sin(p.yaw) * f - Math.cos(p.yaw) * s) * scale;
    p.vz = (Math.cos(p.yaw) * f + Math.sin(p.yaw) * s) * scale;

    if (p.dashCd > 0) p.dashCd--;
    if (pressed & BTN.DASH && p.dashCd <= 0) {
      const df = len > 0.1 ? f / len : 1;
      const ds = len > 0.1 ? s / len : 0;
      const speed = CONFIG.dash.distance / CONFIG.dash.time;
      p.dash = {
        left: ticks(CONFIG.dash.time),
        vx: (Math.sin(p.yaw) * df - Math.cos(p.yaw) * ds) * speed,
        vz: (Math.cos(p.yaw) * df + Math.sin(p.yaw) * ds) * speed,
      };
      p.dashCd = ticks(CONFIG.dash.cooldown);
      p.heal = null;
      this.stopSiphon(p);
      this.emit('dash', { slot: p.slot, x: round(p.x), y: round(p.y), z: round(p.z) });
    }
    if (p.dash) {
      p.vx = p.dash.vx;
      p.vz = p.dash.vz;
      if (--p.dash.left <= 0) p.dash = null;
    }
    if (pressed & BTN.JUMP && p.grounded) {
      p.vy = m.jumpSpeed;
      p.grounded = false;
    }
  }

  touch(p) {
    p.lastCombat = this.tick;
  }

  // Resolves an attack against a fighter. `from` is where it came from (blast centre for explosions).
  applyHit(target, attacker, { damage, balanceCost, from }) {
    if (target.hp <= 0) return;
    this.touch(target);
    this.touch(attacker);
    target.balanceWait = ticks(CONFIG.balanceRegenDelay);
    const facing = Math.sin(target.yaw) * (from.x - target.x) + Math.cos(target.yaw) * (from.z - target.z) >= 0;
    if (target.blocking && facing) {
      const parry = CONFIG.passives.parry;
      let cost = balanceCost;
      if (this.has(target, 'parry') && this.tick - target.blockStart <= ticks(parry.window) && this.tick - target.lastParry >= ticks(parry.interval)) {
        cost *= parry.costFactor;
        target.lastParry = this.tick;
        this.emit('parry', { slot: target.slot });
      }
      target.balance -= cost;
      this.emit('block', { slot: target.slot, by: attacker.slot });
      if (target.balance <= 0) {
        // The blow that empties balance is still blocked; the guard then drops.
        target.balance = 0;
        target.broken = true;
        target.blocking = false;
        this.emit('guardBreak', { slot: target.slot });
      }
      return;
    }
    target.hp = Math.max(0, target.hp - damage);
    target.heal = null;
    this.stopSiphon(target);
    this.emit('hit', { slot: target.slot, by: attacker.slot, x: round(target.x), y: round(target.y + BODY.chest), z: round(target.z) });
    if (target.hp <= 0) this.onDeath(target);
  }

  onDeath(p) {
    p.blocking = false;
    p.mark = null;
    p.mag = { balls: [null, null], chargeStart: -1, converging: null };
    this.emit('death', { slot: p.slot });
  }

  // ---- melee -------------------------------------------------------------------------------

  resolveMelee(p) {
    const cfg = CONFIG.melee;
    if (!p.melee) return;
    const start = ticks(cfg.startup);
    if (p.melee.t < start || p.melee.t >= start + ticks(cfg.active)) return;
    const dir = aimDir(p.yaw, p.pitch);
    const sphere = { x: p.x + dir.x * cfg.reach, y: p.y + 1.3 + dir.y * cfg.reach, z: p.z + dir.z * cfg.reach, r: cfg.radius };
    const hit = p.melee.hit;
    const eye = eyeOf(p);

    for (const target of this.enemies(p)) {
      const key = `p${target.slot}`;
      if (hit.has(key) || !hurtboxHit(sphere, target) || blocked(this, eye, chestOf(target))) continue;
      hit.add(key);
      this.applyHit(target, p, { damage: cfg.damage, balanceCost: cfg.balanceCost, from: p });
    }
    for (const owner of this.enemies(p)) {
      owner.mag.balls.forEach((ball, pole) => {
        const key = `m${owner.slot}:${pole}`;
        if (!ball || hit.has(key) || dist3(ball, sphere) > sphere.r + CONFIG.magnet.ballRadius) return;
        hit.add(key);
        this.damageBall(owner, pole, cfg.damage);
      });
    }
    for (const dest of this.destructibles) {
      const reach = dest.reach + sphere.r;
      if (Math.abs(sphere.x - dest.x) > reach || Math.abs(sphere.z - dest.z) > reach) continue;
      for (let i = 0; i < dest.parts.length; i++) {
        const key = dest.id * 10000 + i;
        if (hit.has(key) || isFinal(dest, dest.parts[i])) continue;
        const b = boxOf(dest, dest.parts[i]);
        const dx = sphere.x - clamp(sphere.x, b.x0, b.x1);
        const dy = sphere.y - clamp(sphere.y, b.y0, b.y1);
        const dz = sphere.z - clamp(sphere.z, b.z0, b.z1);
        if (dx * dx + dy * dy + dz * dz > sphere.r * sphere.r) continue;
        hit.add(key);
        this.damageStructure(dest, i, cfg.structureDamage, p.yaw);
      }
    }
  }

  // ---- skills ------------------------------------------------------------------------------

  castSkill(p, slot, id) {
    if (p.cd[slot] > 0) return;
    if (id === 'bolt') this.castBolt(p, slot);
    else if (id === 'magnet') this.castMagnet(p, slot);
    else if (id === 'swap') this.castSwap(p, slot);
    else if (id === 'siphon') this.startSiphon(p, slot);
  }

  // Deducts mana and ends any heal. Returns false (and does nothing) when mana is short.
  pay(p, base) {
    const cost = this.cost(p, base);
    if (p.mp < cost) return false;
    p.mp -= cost;
    p.heal = null;
    return true;
  }

  castBolt(p, slot) {
    const cfg = CONFIG.bolt;
    if (!this.pay(p, cfg.cost)) return;
    p.cd[slot] = ticks(cfg.cooldown);
    const eye = eyeOf(p);
    const hit = this.aim(p);
    const range = dist3(eye, hit);
    const dir = range > 1 ? { x: (hit.x - eye.x) / range, y: (hit.y - eye.y) / range, z: (hit.z - eye.z) / range } : aimDir(p.yaw, p.pitch);
    this.bolts.push({ id: this.nextBoltId++, owner: p.slot, x: eye.x, y: eye.y, z: eye.z, dir, left: cfg.range });
    this.emit('bolt', { slot: p.slot });
  }

  updateBolts() {
    const cfg = CONFIG.bolt;
    const step = cfg.speed * DT;
    this.bolts = this.bolts.filter((bolt) => {
      const owner = this.players[bolt.owner];
      const d = { x: bolt.dir.x * step, y: bolt.dir.y * step, z: bolt.dir.z * step };
      let wall = null;
      for (const dest of this.destructibles) {
        for (let i = 0; i < dest.parts.length; i++) {
          if (!dest.parts[i].solid) continue;
          const hit = segmentBox(bolt, d, boxOf(dest, dest.parts[i]));
          if (hit && (!wall || hit.enter < wall.enter)) wall = { enter: hit.enter, dest, index: i };
        }
      }
      // Only the first thing in the bolt's path counts.
      for (const k of [0.5, 1]) {
        if (wall && wall.enter < k) break;
        const sphere = { x: bolt.x + d.x * k, y: bolt.y + d.y * k, z: bolt.z + d.z * k, r: cfg.radius };
        for (const target of this.enemies(owner)) {
          if (!hurtboxHit(sphere, target)) continue;
          this.applyHit(target, owner, { damage: cfg.damage, balanceCost: cfg.balanceCost, from: bolt });
          return false;
        }
        for (const other of this.enemies(owner)) {
          const pole = other.mag.balls.findIndex((ball) => ball && dist3(ball, sphere) <= sphere.r + CONFIG.magnet.ballRadius);
          if (pole < 0) continue;
          this.damageBall(other, pole, cfg.damage);
          return false;
        }
      }
      if (wall) {
        this.emit('boltHit', { x: round(bolt.x + d.x * wall.enter), y: round(bolt.y + d.y * wall.enter), z: round(bolt.z + d.z * wall.enter) });
        this.damageStructure(wall.dest, wall.index, cfg.structureDamage, Math.atan2(bolt.dir.x, bolt.dir.z));
        return false;
      }
      bolt.x += d.x;
      bolt.y += d.y;
      bolt.z += d.z;
      bolt.left -= step;
      return bolt.y > 0 && bolt.left > 0;
    });
  }

  // Magnet key: place the missing ball(s), then trigger. Ignored while a pair is converging.
  castMagnet(p, slot) {
    const cfg = CONFIG.magnet;
    const mag = p.mag;
    if (mag.converging) return;
    const pole = mag.balls.indexOf(null);
    if (pole < 0) {
      const charge = (this.tick - mag.chargeStart) / TICK_RATE;
      const [a, b] = mag.balls;
      a.attach = null;
      b.attach = null;
      mag.converging = { t: 0, charge, slot, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 } };
      p.heal = null;
      this.emit('converge', { slot: p.slot });
      return;
    }
    // Balls stick to the ground or wall under the crosshair, never to fighters.
    const { origin, dir } = cameraRay(p);
    const hit = raycast(this, origin, dir, AIM_RANGE, { minDist: CAMERA.back });
    if (hit.type === 'none') return;
    const r = cfg.ballRadius;
    const spot = { x: hit.x + hit.nx * r, y: hit.y + hit.ny * r, z: hit.z + hit.nz * r };
    const eye = eyeOf(p);
    const other = mag.balls[1 - pole];
    if (dist3(eye, spot) > cfg.range || blocked(this, eye, spot)) return;
    if (other && dist3(other, spot) < cfg.minSeparation) return;
    if (!this.pay(p, cfg.cost)) return;
    mag.balls[pole] = { ...spot, hp: cfg.ballHp, attach: hit.type === 'part' ? { dest: hit.dest.id, index: hit.index } : null };
    // Charge runs from the moment the pair is complete, however long the first ball waited.
    if (other) mag.chargeStart = this.tick;
    this.emit('magnet', { slot: p.slot });
  }

  tickConverge(p) {
    const cfg = CONFIG.magnet;
    const mag = p.mag;
    const c = mag.converging;
    const step = cfg.flySpeed * DT;
    c.t++;
    for (const ball of mag.balls) {
      const d = { x: c.mid.x - ball.x, y: c.mid.y - ball.y, z: c.mid.z - ball.z };
      const len = Math.hypot(d.x, d.y, d.z);
      const k = len > step ? step / len : 1;
      const target = { x: ball.x + d.x * k, y: ball.y + d.y * k, z: ball.z + d.z * k };
      // Only real contact detonates: a wall in the way or a timeout just fizzles.
      if (blocked(this, ball, target)) return this.endMagnets(p, 'fizzle', ball);
      Object.assign(ball, target);
    }
    const [a, b] = mag.balls;
    if (dist3(a, b) <= cfg.ballRadius * 2) {
      const centre = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
      const { radius, damage } = magnetPower(c.charge);
      this.endMagnets(p, 'explode', centre, { r: round(radius) });
      this.explode(p, centre, radius, damage);
    } else if (c.t > ticks(cfg.timeout)) {
      this.endMagnets(p, 'fizzle', a);
    }
    return undefined;
  }

  endMagnets(p, event, at, extra = {}) {
    const slot = p.mag.converging.slot;
    p.mag = { balls: [null, null], chargeStart: -1, converging: null };
    p.cd[slot] = ticks(CONFIG.magnet.cooldown);
    this.emit(event, { slot: p.slot, x: round(at.x), y: round(at.y), z: round(at.z), ...extra });
  }

  explode(owner, centre, radius, damage) {
    // Decide who is shielded by walls before the blast removes any of them.
    const victims = this.enemies(owner).filter((target) => {
      const nearest = { x: target.x, y: clamp(centre.y, target.y + 0.2, target.y + BODY.height - 0.2), z: target.z };
      return dist3(centre, nearest) <= radius + BODY.radius && !blocked(this, centre, chestOf(target));
    });
    const parts = [];
    for (const dest of this.destructibles) {
      for (let i = 0; i < dest.parts.length; i++) {
        if (isFinal(dest, dest.parts[i])) continue;
        const b = boxOf(dest, dest.parts[i]);
        const nearest = { x: clamp(centre.x, b.x0, b.x1), y: clamp(centre.y, b.y0, b.y1), z: clamp(centre.z, b.z0, b.z1) };
        if (dist3(centre, nearest) <= radius) parts.push([dest, i]);
      }
    }
    for (const target of victims) this.applyHit(target, owner, { damage, balanceCost: damage, from: centre });
    for (const [dest, i] of parts) this.damageStructure(dest, i, damage, 0);
    for (const other of this.enemies(owner)) {
      other.mag.balls.forEach((ball, pole) => {
        if (ball && dist3(ball, centre) <= radius) this.damageBall(other, pole, damage);
      });
    }
  }

  damageBall(owner, pole, amount) {
    const mag = owner.mag;
    const ball = mag.balls[pole];
    ball.hp -= amount;
    if (ball.hp > 0) return;
    if (mag.converging) {
      this.endMagnets(owner, 'fizzle', ball);
      return;
    }
    // Losing one ball during setup keeps the other but throws away the charge.
    mag.balls[pole] = null;
    mag.chargeStart = -1;
    this.emit('magnetBreak', { slot: owner.slot, x: round(ball.x), y: round(ball.y), z: round(ball.z) });
  }

  // A ball whose wall is gone drops to the ground below, or is lost if nothing valid is there.
  dropBalls(shouldDrop) {
    const r = CONFIG.magnet.ballRadius;
    for (const p of this.players) {
      p.mag.balls.forEach((ball, pole) => {
        if (!ball || !ball.attach || !shouldDrop(ball.attach)) return;
        ball.attach = null;
        ball.y = supportHeight(this, { x0: ball.x - r, x1: ball.x + r, y0: ball.y - r, z0: ball.z - r, z1: ball.z + r }) + r;
        if (pointInSolid(this, ball)) this.damageBall(p, pole, Infinity);
      });
    }
  }

  swapTarget(p) {
    const hit = this.aim(p);
    if (hit.type === 'player') return { kind: 'player', player: hit.player };
    if (hit.type === 'part' && hit.dest.kind === 'crate' && !isFinal(hit.dest, hit.dest.parts[0])) return { kind: 'crate', dest: hit.dest };
    return null;
  }

  // Sight from the caster's eye, range, and room for both parties at each other's position.
  swapValid(p, target) {
    const cfg = CONFIG.swap;
    const eye = eyeOf(p);
    if (target.kind === 'player') {
      const t = target.player;
      if (t.hp <= 0 || dist3(eye, chestOf(t)) > cfg.range) return false;
      if (blocked(this, eye, chestOf(t)) && blocked(this, eye, eyeOf(t))) return false;
      const players = this.players.filter((o) => o !== p && o !== t && o.hp > 0);
      return boxFree(this, bodyBox(t), { players }) && boxFree(this, bodyBox(p), { players });
    }
    const dest = target.dest;
    const part = dest.parts[0];
    if (isFinal(dest, part) || dest.swapSize > 2) return false;
    const box = boxOf(dest, part);
    const centre = { x: dest.x, y: (box.y0 + box.y1) / 2, z: dest.z };
    const top = { x: dest.x, y: box.y1 - 0.05, z: dest.z };
    if (dist3(eye, centre) > cfg.range) return false;
    if (blocked(this, eye, centre, dest.id) && blocked(this, eye, top, dest.id)) return false;
    const players = this.players.filter((o) => o !== p && o.hp > 0);
    const b = part.box;
    const crateAtCaster = { x0: p.x - b.hx, x1: p.x + b.hx, y0: p.y, y1: p.y + b.hy * 2, z0: p.z - b.hz, z1: p.z + b.hz };
    return boxFree(this, bodyBox(dest), { ignoreDest: dest.id, players }) && boxFree(this, crateAtCaster, { ignoreDest: dest.id, players });
  }

  castSwap(p, slot) {
    const cfg = CONFIG.swap;
    const target = this.swapTarget(p);
    // An illegal target costs nothing.
    if (!target || !this.swapValid(p, target) || !this.pay(p, cfg.cost)) return;
    p.cd[slot] = ticks(cfg.cooldown);
    if (target.kind === 'player' && target.player.team !== p.team) {
      p.mark = { target: target.player.slot, t: 0 };
      this.emit('mark', { slot: p.slot, target: target.player.slot });
    } else {
      this.executeSwap(p, target);
    }
  }

  // Enemies get a short warning; breaking sight, range or the landing spot cancels the swap.
  tickMark(p) {
    const target = { kind: 'player', player: this.players[p.mark.target] };
    if (!this.swapValid(p, target)) {
      p.mark = null;
      this.emit('swapCancel', { slot: p.slot });
    } else if (++p.mark.t >= ticks(CONFIG.swap.markTime)) {
      p.mark = null;
      this.executeSwap(p, target);
    }
  }

  executeSwap(p, target) {
    const from = { x: p.x, y: p.y, z: p.z };
    const other = target.kind === 'player' ? target.player : target.dest;
    const to = { x: other.x, y: other.y, z: other.z };
    Object.assign(other, from);
    Object.assign(p, to);
    for (const mover of target.kind === 'player' ? [p, other] : [p]) {
      mover.vy = 0;
      mover.prevY = mover.y;
      mover.grounded = false;
    }
    if (target.kind === 'crate') {
      other.vy = 0;
      this.movedDests.add(other.id);
      this.navVersion++;
      this.dropBalls((attach) => attach.dest === other.id);
    }
    this.emit('swap', { slot: p.slot, ax: round(from.x), ay: round(from.y), az: round(from.z), bx: round(to.x), by: round(to.y), bz: round(to.z) });
  }

  siphonTarget(p) {
    const cfg = CONFIG.siphon;
    const eye = eyeOf(p);
    const dir = aimDir(p.yaw, 0);
    let best = null;
    for (const target of this.enemies(p)) {
      const dx = target.x - p.x;
      const dz = target.z - p.z;
      const range = Math.hypot(dx, target.y - p.y, dz);
      const flat = Math.hypot(dx, dz) || 1;
      if (range > cfg.range || (dir.x * dx + dir.z * dz) / flat < cfg.coneCos) continue;
      if (blocked(this, eye, chestOf(target))) continue;
      if (!best || range < best.range) best = { target, range };
    }
    return best?.target ?? null;
  }

  startSiphon(p, slot) {
    const target = this.siphonTarget(p);
    if (!target || target.mp <= 0 || !this.pay(p, CONFIG.siphon.cost)) return;
    p.siphon = { t: 0, target: target.slot, slot };
    this.emit('siphon', { slot: p.slot, target: target.slot });
  }

  tickSiphon(p) {
    const cfg = CONFIG.siphon;
    const s = p.siphon;
    const target = this.players[s.target];
    const inReach = target.hp > 0 && Math.hypot(target.x - p.x, target.y - p.y, target.z - p.z) <= cfg.range && !blocked(this, eyeOf(p), chestOf(target));
    if (!inReach) {
      this.stopSiphon(p);
      return;
    }
    const channel = ++s.t - ticks(cfg.windup);
    if (channel <= 0) return;
    // Mana moved is capped by what the target really has left; an empty target yields nothing.
    const drained = Math.min(cfg.drainPerSec * DT, target.mp);
    target.mp -= drained;
    if (target.mp < 1e-9) target.mp = 0;
    p.mp = Math.min(CONFIG.mp, p.mp + drained * cfg.gainRatio);
    if (drained > 0) {
      this.touch(p);
      this.touch(target);
    }
    if (target.mp <= 0 || channel >= ticks(cfg.maxChannel)) this.stopSiphon(p);
  }

  stopSiphon(p) {
    if (!p.siphon) return;
    p.cd[p.siphon.slot] = ticks(CONFIG.siphon.cooldown);
    p.siphon = null;
  }

  // ---- world -------------------------------------------------------------------------------

  damageStructure(dest, index, amount, yaw) {
    const out = { changed: new Set(), events: this.events };
    damagePart(dest, index, amount, yaw, out);
    let opened = false;
    for (const i of out.changed) {
      this.dirtyParts.add(dest.id * 10000 + i);
      if (isFinal(dest, dest.parts[i])) opened = true;
    }
    if (!opened) return;
    this.navVersion++;
    this.dropBalls((attach) => attach.dest === dest.id && isFinal(dest, dest.parts[attach.index]));
  }

  updateCrates() {
    for (const dest of this.destructibles) {
      if (!dest.dynamic) continue;
      const support = supportHeight(this, boxOf(dest, dest.parts[0]), dest.id);
      if (dest.y <= support) {
        dest.vy = 0;
        continue;
      }
      dest.vy -= GRAVITY * DT;
      dest.y = Math.max(support, dest.y + dest.vy * DT);
      this.movedDests.add(dest.id);
      if (dest.y === support) this.navVersion++;
    }
  }

  separatePlayers() {
    const min = BODY.radius * 2;
    for (let i = 0; i < this.players.length; i++) {
      for (let j = i + 1; j < this.players.length; j++) {
        const a = this.players[i];
        const b = this.players[j];
        if (a.hp <= 0 || b.hp <= 0 || a.y >= b.y + BODY.height || b.y >= a.y + BODY.height) continue;
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let dist = Math.hypot(dx, dz);
        if (dist >= min) continue;
        if (dist < 1e-6) { dx = 1; dz = 0; dist = 1; }
        const push = (min - dist) / 2;
        a.x -= (dx / dist) * push;
        a.z -= (dz / dist) * push;
        b.x += (dx / dist) * push;
        b.z += (dz / dist) * push;
      }
    }
  }

  collideWorld(p) {
    const r = BODY.radius;
    let ground = 0;
    for (const dest of this.destructibles) {
      if (Math.abs(p.x - dest.x) > dest.reach + r || Math.abs(p.z - dest.z) > dest.reach + r) continue;
      for (const part of dest.parts) {
        if (!part.solid) continue;
        const b = boxOf(dest, part);
        const dx = p.x - clamp(p.x, b.x0, b.x1);
        const dz = p.z - clamp(p.z, b.z0, b.z1);
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        if (p.vy > 0 && p.prevY + BODY.height <= b.y0 + TOP_TOLERANCE && p.y + BODY.height >= b.y0) {
          p.y = b.y0 - BODY.height;
          p.vy = 0;
          continue;
        }
        // Walk onto architectural treads without requiring a jump. Never step up
        // arbitrary walls, and do not lift an airborne fighter onto stairs.
        if (part.role === 'stair' && p.grounded && p.vy <= 0 && b.y1 > p.prevY && b.y1 <= p.prevY + 0.22) {
          const raised = { ...p, y: b.y1 };
          if (boxFree(this, bodyBox(raised))) {
            ground = Math.max(ground, b.y1);
            continue;
          }
        }
        if (p.prevY >= b.y1 - TOP_TOLERANCE) {
          ground = Math.max(ground, b.y1);
          continue;
        }
        if (p.y + BODY.height <= b.y0) continue;
        if (d2 > 1e-9) {
          const dist = Math.sqrt(d2);
          p.x += (dx / dist) * (r - dist);
          p.z += (dz / dist) * (r - dist);
        } else {
          const exit = [
            [p.x - b.x0 + r, -1, 0], [b.x1 - p.x + r, 1, 0],
            [p.z - b.z0 + r, 0, -1], [b.z1 - p.z + r, 0, 1],
          ].sort((m, n) => m[0] - n[0])[0];
          p.x += exit[1] * exit[0];
          p.z += exit[2] * exit[0];
        }
      }
    }
    if (p.y <= ground && p.vy <= 0) {
      p.y = ground;
      p.vy = 0;
      p.grounded = true;
    } else if (p.y > ground + 1e-4) {
      p.grounded = false;
    }
  }

  checkRoundEnd() {
    const health = [0, 0];
    for (const p of this.players) health[p.team] += p.hp;
    const timeUp = this.tick - COUNTDOWN_TICKS >= CONFIG.roundSeconds * TICK_RATE;
    if (health[0] > 0 && health[1] > 0 && !timeUp) return;
    // Both sides falling in the same step is a draw.
    this.finish(health[0] === health[1] ? -1 : health[0] > health[1] ? 0 : 1, health[0] > 0 && health[1] > 0 ? 'time' : 'ko');
  }

  finish(winner, reason) {
    if (this.over) return;
    this.over = true;
    this.winner = winner;
    this.reason = reason;
  }

  // ---- views sent to clients ---------------------------------------------------------------

  playerView(p) {
    const mag = p.mag;
    // Seconds the pair has been charging (frozen once it is triggered).
    const charge = mag.converging ? mag.converging.charge : mag.chargeStart < 0 ? 0 : (this.tick - mag.chargeStart) / TICK_RATE;
    const view = {
      team: p.team,
      x: round(p.x), y: round(p.y), z: round(p.z), yaw: round(p.yaw), pitch: round(p.pitch),
      hp: round(p.hp), mp: round(p.mp), bal: round(p.balance),
      st: p.hp <= 0 ? 'ko' : p.melee ? 'melee' : p.blocking ? 'block' : p.siphon ? 'siphon' : p.heal ? 'heal' : 'idle',
      af: p.melee?.t ?? 0,
      broken: p.broken,
      healing: Boolean(p.heal && p.heal.t > ticks(CONFIG.heal.windup)),
      siphon: p.siphon ? { target: p.siphon.target, active: p.siphon.t > ticks(CONFIG.siphon.windup) } : null,
      mark: p.mark ? p.mark.target : -1,
      cd: p.cd.map((c) => round(c / TICK_RATE)),
      dashCd: round(p.dashCd / TICK_RATE),
      mag: { count: mag.balls.filter(Boolean).length, charge: round(charge), flying: Boolean(mag.converging) },
    };
    if (p.hp > 0 && p.loadout.actives.includes('swap')) {
      const target = this.swapTarget(p);
      if (target) view.aim = { kind: target.kind, id: target.kind === 'player' ? target.player.slot : target.dest.id, ok: this.swapValid(p, target) };
    }
    return view;
  }

  partView(dest, index) {
    const part = dest.parts[index];
    return { d: dest.id, p: index, hp: round(part.hp), stage: part.stage, cy: part.box.cy, hy: part.box.hy, yaw: round(part.yaw), solid: part.solid };
  }

  entityViews() {
    const magnets = [];
    for (const p of this.players) {
      p.mag.balls.forEach((ball, pole) => {
        if (ball) magnets.push({ o: p.slot, k: pole, x: round(ball.x), y: round(ball.y), z: round(ball.z) });
      });
    }
    return { magnets, bolts: this.bolts.map((b) => ({ id: b.id, o: b.owner, x: round(b.x), y: round(b.y), z: round(b.z) })) };
  }

  snapshot() {
    const parts = [...this.dirtyParts].map((key) => this.partView(this.destructibles[Math.floor(key / 10000)], key % 10000));
    const moved = [...this.movedDests].map((id) => {
      const d = this.destructibles[id];
      return { d: id, x: round(d.x), y: round(d.y), z: round(d.z) };
    });
    this.dirtyParts.clear();
    this.movedDests.clear();
    const events = this.events;
    this.events = [];
    const roundTick = Math.max(0, this.tick - COUNTDOWN_TICKS);
    return {
      t: 'snap',
      tick: this.tick,
      countdown: Math.max(0, Math.ceil((COUNTDOWN_TICKS - this.tick) / TICK_RATE)),
      time: Math.max(0, Math.ceil(CONFIG.roundSeconds - roundTick / TICK_RATE)),
      players: this.players.map((p) => this.playerView(p)),
      ...this.entityViews(),
      parts,
      moved,
      events,
    };
  }

  fullState() {
    return {
      stage: this.stageId,
      half: this.half,
      destructibles: this.destructibles,
      players: this.players.map((p) => ({ ...this.playerView(p), loadout: p.loadout })),
      ...this.entityViews(),
    };
  }
}
