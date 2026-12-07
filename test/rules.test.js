import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG, magnetPower } from '../shared/config.js';
import { STAGES } from '../shared/stages.js';
import { validateLoadout } from '../shared/skills.js';
import { COUNTDOWN_TICKS, TICK_RATE } from '../shared/constants.js';
import { Match } from '../shared/sim.js';
import { eyeOf, aimAt, magnetSpot } from '../shared/aim.js';
import { isFinal } from '../shared/destructibles.js';
import { BTN, loadout, run, place, hold, tap, duel, events, near } from './helpers.js';

const ground = (x, z) => ({ x, y: 0, z });

test('stage layouts are point-symmetric for both sides', () => {
  for (const stage of Object.values(STAGES)) {
    const key = (d, s) => `${d.kind}:${(s * d.x).toFixed(3)}:${(s * d.z).toFixed(3)}`.replaceAll('-0.000', '0.000');
    const dests = stage.build();
    const seen = new Set(dests.map((d) => key(d, 1)));
    for (const d of dests) assert.ok(seen.has(key(d, -1)), `${stage.id} lacks mirror of ${key(d, 1)}`);
    for (const n of [2, 4]) {
      const sum = stage.spawns[n].reduce((acc, s) => [acc[0] + s.x, acc[1] + s.z], [0, 0]);
      assert.deepEqual(sum.map(Math.abs), [0, 0]);
    }
  }
});

test('loadouts need exactly two different actives and one passive', () => {
  const ok = (l) => validateLoadout(l) !== null;
  assert.ok(ok({ actives: ['magnet', 'swap'], passive: 'eco' }));
  assert.ok(!ok({ actives: ['magnet'], passive: 'eco' }));
  assert.ok(!ok({ actives: ['magnet', 'magnet'], passive: 'eco' }));
  assert.ok(!ok({ actives: ['magnet', 'swap', 'bolt'], passive: 'eco' }));
  assert.ok(!ok({ actives: ['magnet', 'eco'], passive: 'eco' }));
  assert.ok(!ok({ actives: ['magnet', 'swap'], passive: 'bolt' }));
  assert.ok(!ok({ actives: ['magnet', 'constructor'], passive: 'eco' }));
});

// ---- movement ---------------------------------------------------------------------------------

test('holding sprint runs faster, but not while blocking', () => {
  const travel = (btn) => {
    const match = duel({ gap: 12 });
    const a = match.players[0];
    hold(match, 0, { f: 1, btn });
    const x = a.x;
    run(match, 1);
    return a.x - x;
  };
  assert.ok(near(travel(0), CONFIG.move.speed, 0.01));
  assert.ok(near(travel(BTN.SPRINT), CONFIG.move.speed * CONFIG.move.sprintFactor, 0.01));
  assert.ok(near(travel(BTN.SPRINT | BTN.BLOCK), CONFIG.move.speed * CONFIG.move.blockFactor, 0.01));
});

test('dash covers its distance in the held direction, forward when standing still, then goes on cooldown', () => {
  const match = duel({ gap: 12 });
  const a = match.players[0];
  hold(match, 0, { s: 1, btn: BTN.DASH });
  const start = { x: a.x, z: a.z };
  run(match, CONFIG.dash.time + 0.05);
  hold(match, 0);
  match.step();
  assert.ok(near(a.z - start.z, CONFIG.dash.distance, 0.5), 'dashed to the right of its facing');
  assert.ok(near(a.x, start.x, 0.2));

  const from = { x: a.x, z: a.z };
  const moved = () => Math.hypot(a.x - from.x, a.z - from.z);
  const ahead = { x: a.x + 10, y: 1.1, z: a.z };
  tap(match, 0, BTN.DASH, ahead);
  run(match, 0.5);
  assert.ok(moved() < 0.01, 'still on cooldown');
  run(match, CONFIG.dash.cooldown);
  tap(match, 0, BTN.DASH, ahead);
  run(match, 0.5);
  assert.ok(near(a.x - from.x, CONFIG.dash.distance, 0.1), 'no direction held: straight ahead, towards the aim');
});

test('a jump is high enough to land on top of a one-metre crate', () => {
  const match = duel();
  const a = match.players[0];
  const crate = match.destructibles.find((d) => d.kind === 'crate' && d.x === -9 && d.z === -5);
  place(a, -10.3, -5);
  const ahead = { x: -5, y: 1.1, z: -5 };
  hold(match, 0, { f: 1, btn: BTN.JUMP, at: ahead });
  run(match, 0.3);
  hold(match, 0, { at: ahead });
  run(match, 0.7);
  assert.equal(a.y, crate.size[1]);
  assert.ok(Math.abs(a.x - crate.x) < 0.85, `standing on it, at x=${a.x.toFixed(2)}`);
});

test('crouching halves the walking pace, sprint or not, and ducks under a shot at head height', () => {
  const match = duel({ gap: 12 });
  const [a, b] = match.players;
  hold(match, 0, { f: 1, btn: BTN.CROUCH | BTN.SPRINT });
  const x = a.x;
  run(match, 1);
  assert.equal(a.crouching, true);
  assert.ok(near(a.x - x, CONFIG.move.speed * CONFIG.move.crouchFactor, 0.01));
  hold(match, 0);
  match.step();
  assert.equal(a.crouching, false, 'stands back up on release');

  const head = { x: b.x, y: 1.6, z: b.z };
  hold(match, 1, { btn: BTN.CROUCH });
  match.step();
  tap(match, 0, BTN.SKILL1, head);
  while (match.bolts.length) match.step();
  assert.equal(b.hp, CONFIG.hp, 'the bolt passes overhead');
  hold(match, 1);
  run(match, CONFIG.bolt.cooldown);
  tap(match, 0, BTN.SKILL1, head);
  while (match.bolts.length) match.step();
  assert.equal(b.hp, CONFIG.hp - CONFIG.bolt.damage, 'standing, the same shot lands');
});

test('a dash stops at a wall and interrupts healing', () => {
  const match = duel();
  const a = match.players[0];
  place(a, -2, 4.5);
  a.hp = 50;
  hold(match, 0, { btn: BTN.HEAL, at: { x: 5, y: 1, z: 4.5 } });
  run(match, CONFIG.heal.windup + 0.2);
  assert.ok(a.heal);
  hold(match, 0, { btn: BTN.HEAL | BTN.DASH, at: { x: 5, y: 1, z: 4.5 } });
  match.step();
  assert.equal(a.heal, null);
  run(match, 0.5);
  assert.ok(a.x < -0.3 - 0.34, `stopped by the divider, at x=${a.x.toFixed(2)}`);
});

// ---- 1. resources and healing ---------------------------------------------------------------

test('a skill does not fire without enough mana', () => {
  const match = duel();
  match.players[0].mp = CONFIG.bolt.cost - 1;
  tap(match, 0, BTN.SKILL1);
  assert.equal(match.bolts.length, 0);
  assert.ok(match.players[0].mp < CONFIG.bolt.cost);
  match.players[0].mp = CONFIG.bolt.cost;
  tap(match, 0, BTN.SKILL1);
  assert.equal(match.bolts.length, 1);
  assert.ok(match.players[0].mp < 0.2, 'mana was spent');
});

test('melee deals damage once per swing and can be repeated every interval', () => {
  const match = duel({ gap: 1.2 });
  hold(match, 0, { btn: BTN.MELEE });
  run(match, CONFIG.melee.interval - 0.05);
  assert.equal(match.players[1].hp, CONFIG.hp - CONFIG.melee.damage);
  run(match, CONFIG.melee.interval);
  assert.equal(match.players[1].hp, CONFIG.hp - CONFIG.melee.damage * 2);
});

test('blocking costs balance only on impact; the breaking blow is still blocked, then the guard drops', () => {
  const match = duel({ gap: 1.2 });
  const b = match.players[1];
  hold(match, 1, { btn: BTN.BLOCK });
  run(match, 3);
  assert.equal(b.balance, CONFIG.balance, 'holding the guard is free');

  hold(match, 0, { btn: BTN.MELEE });
  let hits = 0;
  while (!b.broken && hits < 20) {
    run(match, CONFIG.melee.interval);
    hits++;
  }
  assert.equal(hits, Math.ceil(CONFIG.balance / CONFIG.melee.balanceCost));
  assert.equal(b.hp, CONFIG.hp, 'every blow up to and including the breaking one was blocked');
  assert.equal(b.blocking, false);

  run(match, CONFIG.melee.interval);
  assert.equal(b.hp, CONFIG.hp - CONFIG.melee.damage, 'still holding block, but the guard is broken');
});

test('a broken guard cannot be raised again until balance is back to the threshold', () => {
  const match = duel({ gap: 1.2 });
  const b = match.players[1];
  Object.assign(b, { balance: 0, broken: true, balanceWait: 0 });
  hold(match, 1, { btn: BTN.BLOCK });
  run(match, (CONFIG.balanceToReraise - 2) / CONFIG.balanceRegen);
  assert.equal(b.blocking, false);
  run(match, 4 / CONFIG.balanceRegen);
  assert.equal(b.blocking, true);
});

test('a blocked hit postpones balance recovery', () => {
  const match = duel({ gap: 1.2 });
  const b = match.players[1];
  hold(match, 1, { btn: BTN.BLOCK });
  run(match, 0.5);
  tap(match, 0, BTN.MELEE);
  run(match, 0.3);
  const after = CONFIG.balance - CONFIG.melee.balanceCost;
  assert.equal(b.balance, after);
  run(match, CONFIG.balanceRegenDelay - 0.5);
  assert.equal(b.balance, after, 'no recovery during the delay');
  run(match, 1);
  assert.ok(b.balance > after);
});

test('attacks from behind ignore the guard', () => {
  const match = duel({ gap: 1.2 });
  const b = match.players[1];
  hold(match, 1, { btn: BTN.BLOCK, at: ground(20, -7.5) });
  tap(match, 0, BTN.MELEE);
  run(match, 0.3);
  assert.equal(b.hp, CONFIG.hp - CONFIG.melee.damage);
  assert.equal(b.balance, CONFIG.balance);
});

test('healing winds up, charges only for health restored, and keeps what was healed on release', () => {
  const match = duel();
  const a = match.players[0];
  a.hp = 50;
  hold(match, 0, { btn: BTN.HEAL });
  run(match, CONFIG.heal.windup);
  assert.equal(a.hp, 50, 'nothing during the wind-up');
  const mp = a.mp;
  run(match, 1);
  assert.ok(near(a.hp, 50 + CONFIG.heal.hpPerSec, 0.11));
  assert.ok(near(mp - a.mp, CONFIG.heal.mpPerSec, 0.2), 'no natural regen while healing');
  hold(match, 0);
  const kept = a.hp;
  run(match, 1);
  assert.equal(a.hp, kept);

  a.hp = CONFIG.hp - 1;
  const before = a.mp;
  hold(match, 0, { btn: BTN.HEAL });
  run(match, CONFIG.heal.windup + 1);
  assert.equal(a.hp, CONFIG.hp);
  assert.ok(before - a.mp < CONFIG.heal.mpPerSec / CONFIG.heal.hpPerSec + 0.01, 'paid for one point only');
});

test('a bolt interrupts healing: no more health or mana changes hands', () => {
  const match = duel();
  const [a, b] = match.players;
  b.hp = 50;
  hold(match, 1, { btn: BTN.HEAL });
  run(match, CONFIG.heal.windup + 0.5);
  assert.ok(b.hp > 50);
  tap(match, 0, BTN.SKILL1);
  while (match.bolts.length) match.step();
  assert.equal(b.heal, null);
  const hp = b.hp;
  run(match, 0.3);
  assert.equal(b.hp, hp, 'heal restarts from its wind-up');
  assert.ok(a.mp < CONFIG.mp);
});

test('healing carries on behind a raised guard; swinging still cancels it', () => {
  const match = duel();
  const a = match.players[0];
  a.hp = 50;
  hold(match, 0, { btn: BTN.HEAL | BTN.BLOCK });
  run(match, CONFIG.heal.windup + 1);
  assert.equal(a.blocking, true);
  assert.ok(near(a.hp, 50 + CONFIG.heal.hpPerSec, 0.11));
  const hp = a.hp;
  hold(match, 0, { btn: BTN.HEAL | BTN.MELEE });
  run(match, 1.5);
  assert.equal(a.hp, hp, 'swinging keeps cancelling the heal');
});

test('a blocked blow leaves the heal running; only one that takes health interrupts it', () => {
  const match = duel({ gap: 1.2 });
  const b = match.players[1];
  b.hp = 50;
  hold(match, 1, { btn: BTN.HEAL | BTN.BLOCK });
  run(match, CONFIG.heal.windup + 0.2);
  tap(match, 0, BTN.MELEE);
  run(match, 0.3);
  assert.equal(b.balance, CONFIG.balance - CONFIG.melee.balanceCost, 'the guard took it');
  assert.ok(b.heal.t > CONFIG.heal.windup * TICK_RATE, 'still healing');

  hold(match, 1, { btn: BTN.HEAL | BTN.BLOCK, at: ground(20, -7.5) });
  run(match, CONFIG.melee.interval);
  const hp = b.hp;
  tap(match, 0, BTN.MELEE);
  run(match, 0.2);
  assert.ok(b.hp < hp, 'struck from behind');
  assert.ok(b.heal.t < CONFIG.heal.windup * TICK_RATE, 'back to the wind-up');
});

// ---- 2. magnet life cycle -------------------------------------------------------------------

const MAGNET = loadout('magnet', 'bolt');

function throwPair(match, first, second, wait = 0) {
  tap(match, 0, BTN.SKILL1, first);
  run(match, wait);
  tap(match, 0, BTN.SKILL1, second);
}

function detonate(match) {
  tap(match, 0, BTN.SKILL1);
  const seen = [];
  for (let i = 0; i < 300 && match.players[0].mag.converging; i++) {
    match.step();
    seen.push(...match.events.filter((e) => e.type === 'explode' || e.type === 'fizzle'));
    match.events = [];
  }
  return seen;
}

test('charge counts from the second ball: waiting on the first adds nothing', () => {
  const match = duel({ a: MAGNET, gap: 6 });
  const [a, b] = match.players;
  throwPair(match, ground(-8, -7.5), ground(-6, -7.5), 10);
  assert.equal(a.mag.balls.filter(Boolean).length, 2);
  const [result] = detonate(match);
  assert.equal(result.type, 'explode');
  assert.ok(near(result.r, CONFIG.magnet.baseRadius, 0.05));
  assert.ok(near(CONFIG.hp - b.hp, CONFIG.magnet.baseDamage, 0.2));
});

test('power keeps growing with charge time for as long as the balls stay apart', () => {
  const blast = (seconds) => {
    const match = duel({ a: MAGNET, gap: 6 });
    throwPair(match, ground(-10.5, -7.5), ground(-3.5, -7.5));
    run(match, seconds);
    const [result] = detonate(match);
    return { r: result.r, damage: CONFIG.hp - match.players[1].hp };
  };
  const [short, long, longer] = [4, 20, 50].map(blast);
  assert.ok(near(short.damage, magnetPower(4).damage, 0.2) && near(short.r, magnetPower(4).radius, 0.02));
  assert.ok(near(long.damage, magnetPower(20).damage, 0.2) && near(long.r, magnetPower(20).radius, 0.02));
  assert.ok(long.damage > short.damage && long.r > short.r, 'still growing well past the first seconds');
  assert.equal(longer.damage, CONFIG.hp, 'left long enough it is lethal');
});

test('each throw costs mana, triggering is free, and a pair only explodes once', () => {
  const match = duel({ a: MAGNET, gap: 6 });
  const a = match.players[0];
  a.mp = 50;
  throwPair(match, ground(-8, -7.5), ground(-6, -7.5));
  assert.ok(near(50 - a.mp, CONFIG.magnet.cost * 2, 0.3));
  const mp = a.mp;
  const results = detonate(match);
  assert.equal(results.length, 1);
  assert.ok(a.mp >= mp, 'no charge for the trigger');
  assert.deepEqual(a.mag.balls, [null, null]);
  run(match, 5);
  assert.equal(events(match, 'explode').length, 0, 'nothing left to go off later');
});

test('breaking a ball keeps the other, resets the charge, and only the missing ball can be re-thrown', () => {
  const match = duel({ a: MAGNET, gap: 3 });
  const [a, b] = match.players;
  throwPair(match, ground(-10.6, -7.5), ground(-6, -7.5));
  run(match, 3);
  hold(match, 1, { btn: BTN.MELEE, at: { x: -10.6, y: 0.3, z: -7.5 } });
  run(match, 0.4);
  hold(match, 1);
  assert.equal(a.mag.balls.filter(Boolean).length, 1, 'one ball was smashed');
  assert.equal(a.mag.chargeStart, -1);

  tap(match, 0, BTN.SKILL1, ground(-8, -5));
  assert.equal(a.mag.balls.filter(Boolean).length, 2);
  place(b, -7, -6.25);
  const [result] = detonate(match);
  assert.ok(near(result.r, CONFIG.magnet.baseRadius, 0.05), 'charge restarted with the replacement');
});

test('mashing the key while the pair is converging does not create a third ball', () => {
  const match = duel({ a: MAGNET, gap: 6 });
  const a = match.players[0];
  throwPair(match, ground(-8, -7.5), ground(-3, -7.5));
  const mp = a.mp;
  tap(match, 0, BTN.SKILL1);
  for (let i = 0; i < 6; i++) tap(match, 0, BTN.SKILL1, ground(-10, -6));
  assert.equal(a.mag.balls.filter(Boolean).length, 2);
  assert.ok(a.mp >= mp);
});

test('a wall between the balls means no explosion, and the skill is usable again after its cooldown', () => {
  const match = duel({ a: MAGNET });
  const [a, b] = match.players;
  place(a, 0, 8.5);
  place(b, 0, 5.5 + 3.4);
  place(b, 1.2, 5);
  throwPair(match, ground(-2, 5), ground(2, 5));
  assert.equal(a.mag.balls.filter(Boolean).length, 2, 'both spots are visible round the wall tip');
  run(match, 4);
  const results = detonate(match);
  assert.deepEqual(results.map((r) => r.type), ['fizzle']);
  assert.equal(b.hp, CONFIG.hp);
  assert.deepEqual(a.mag.balls, [null, null]);

  tap(match, 0, BTN.SKILL1, ground(-2, 5));
  assert.deepEqual(a.mag.balls, [null, null], 'on cooldown');
  run(match, CONFIG.magnet.cooldown);
  tap(match, 0, BTN.SKILL1, ground(-2, 5));
  assert.equal(a.mag.balls.filter(Boolean).length, 1);
});

test('a solid wall shields a fighter from the blast; the open side is hit and can block it', () => {
  const shielded = duel({ a: MAGNET });
  place(shielded.players[0], -6, 4.5 - 2.5);
  place(shielded.players[1], 1.3, 4.5);
  throwPair(shielded, ground(-1.2, 3.5), ground(-1.2, 5.5));
  run(shielded, 8);
  assert.equal(detonate(shielded)[0].type, 'explode');
  assert.equal(shielded.players[1].hp, CONFIG.hp);

  const guarded = duel({ a: MAGNET, gap: 6 });
  const b = guarded.players[1];
  throwPair(guarded, ground(-9.5, -7.5), ground(-7.5, -7.5));
  hold(guarded, 1, { btn: BTN.BLOCK });
  run(guarded, 4);
  detonate(guarded);
  assert.equal(b.hp, CONFIG.hp);
  assert.ok(near(CONFIG.balance - b.balance, magnetPower(4).damage, 0.2), 'blocking a blast costs balance equal to its damage');
});

test('a blast hurts everyone in reach, the fighter who set it off included', () => {
  const match = duel({ a: MAGNET, gap: 6 });
  const [a, b] = match.players;
  throwPair(match, ground(-10.5, -7.5), ground(-8.5, -7.5));
  place(a, -9.5, -6.8);
  assert.equal(detonate(match)[0].type, 'explode');
  assert.ok(near(CONFIG.hp - a.hp, CONFIG.magnet.baseDamage, 0.2), 'standing by its own magnets');
  assert.equal(b.hp, CONFIG.hp, 'the enemy was out of reach');
});

test('a ball on a wall that gets demolished drops to the ground', () => {
  const match = duel({ a: MAGNET });
  const [a, b] = match.players;
  place(a, -7.5, 7);
  place(b, -7.5, 1.5);
  tap(match, 0, BTN.SKILL1, { x: -7.5, y: 2, z: 4.25 });
  const ball = a.mag.balls[0];
  assert.ok(ball && ball.attach && ball.y > 1.5, 'stuck to the wall face');
  const wall = match.destructibles[ball.attach.dest];
  match.damageStructure(wall, ball.attach.index, CONFIG.wallSegmentHp, 0);
  assert.equal(a.mag.balls[0].y, CONFIG.magnet.ballRadius);
  assert.equal(a.mag.balls[0].attach, null);
});

test('balls swell while charging and go off by themselves the moment they touch', () => {
  const match = duel({ a: MAGNET, gap: 6 });
  const [a, b] = match.players;
  const gap = 1.2;
  throwPair(match, ground(-7.6, -7.5), ground(-7.6 + gap, -7.5));
  const touchAt = (gap / 2 - CONFIG.magnet.ballRadius) / CONFIG.magnet.ballGrowth;
  run(match, touchAt / 2);
  const [first, second] = a.mag.balls;
  assert.ok(near(first.r, magnetPower(touchAt / 2).ballRadius, 0.01) && first.r === second.r, 'both grew');
  assert.ok(near(first.y, first.r, 0.01), 'still resting on the ground, not sunk into it');
  assert.equal(events(match, 'explode').length, 0);

  run(match, touchAt / 2 + 0.1);
  const [result] = events(match, 'explode');
  assert.ok(result, 'no trigger press was needed');
  assert.ok(near(result.r, magnetPower(touchAt).radius, 0.03));
  assert.ok(near(CONFIG.hp - b.hp, magnetPower(touchAt).damage, 0.3));
  assert.deepEqual(a.mag.balls, [null, null]);
  assert.ok(a.cd[0] > 0, 'the skill goes on cooldown as after a manual trigger');
});

test('balls can hang in the air, where a bolt aimed at one still breaks it', () => {
  const match = duel({ a: MAGNET, gap: 6 });
  const [a, b] = match.players;
  tap(match, 0, BTN.SKILL1, { x: -3, y: 12, z: -9 });
  const ball = a.mag.balls[0];
  assert.ok(ball && ball.y > 5 && ball.attach === null, 'placed with nothing under the crosshair');
  assert.ok(near(Math.hypot(ball.x - a.x, ball.y - eyeOf(a).y, ball.z - a.z), CONFIG.magnet.range, 0.6), 'at full range');
  const height = ball.y;
  run(match, 2);
  assert.equal(a.mag.balls[0].y, height, 'it does not fall');

  const shots = Math.ceil(CONFIG.magnet.ballHp / CONFIG.bolt.damage);
  for (let shot = 0; shot < shots; shot++) {
    assert.ok(a.mag.balls[0], 'still up before the last shot');
    tap(match, 1, BTN.SKILL1, ball);
    run(match, 1.5);
  }
  assert.equal(a.mag.balls[0], null);
  assert.equal(events(match, 'magnetHit').length, shots - 1, 'every hit short of the last is signalled');
  assert.equal(events(match, 'magnetBreak').length, 1);

  throwPair(match, { x: -3, y: 12, z: -9 }, { x: -3, y: 12, z: -6 });
  assert.equal(a.mag.balls.filter(Boolean).length, 2);
  const [result] = detonate(match);
  assert.equal(result.type, 'explode');
  assert.ok(result.y > 5, 'the pair met in mid-air');
  assert.equal(b.hp, CONFIG.hp, 'far above the fighter on the ground');
});

test('the placement preview, worked out from the scene and view alone, is where the ball goes', () => {
  const match = duel({ a: MAGNET, gap: 6 });
  const a = match.players[0];
  const cases = [['sky', { x: -3, y: 12, z: -9 }, false], ['ground', ground(-8, -6), true], ['wall', { x: -7, y: 1, z: -1.5 }, true]];
  for (const [name, at, onSurface] of cases) {
    const view = aimAt(a, at);
    const preview = magnetSpot({ destructibles: match.destructibles }, { x: a.x, y: a.y, z: a.z }, view.yaw, view.pitch);
    tap(match, 0, BTN.SKILL1, at);
    const ball = a.mag.balls[0];
    assert.ok(ball && preview.clear, `${name}: placed`);
    assert.deepEqual([preview.x, preview.y, preview.z], [ball.x, ball.y, ball.z], name);
    assert.equal(Boolean(preview.hit), onSurface, `${name}: floating or not`);
    a.mag.balls = [null, null];
  }
});

test('an uncharged blast levels the house wall it reaches', () => {
  const match = new Match({ stageId: 'city', entrants: [{ team: 0, loadout: MAGNET }, { team: 1, loadout: MAGNET }] });
  for (let i = 0; i <= COUNTDOWN_TICKS; i++) match.step();
  const house = match.destructibles[0];
  const sill = house.parts.find((part) => part.role === 'wall' && part.box.cx === -4.5 && part.box.cz === 6 && part.box.cy === 0.55);
  assert.ok(sill.solid && sill.hp > CONFIG.magnet.baseDamage);
  place(match.players[0], house.x - 4.5, house.z + 11);
  throwPair(match, ground(house.x - 5.5, house.z + 7), ground(house.x - 3.5, house.z + 7));
  assert.equal(detonate(match)[0].type, 'explode');
  assert.ok(isFinal(house, sill) && !sill.solid, 'reduced to rubble that can be walked through');
  assert.ok(Math.cos(sill.yaw) < -0.99, 'and thrown away from the blast, into the house');
});

// ---- 3. swap legality -----------------------------------------------------------------------

const SWAP = loadout('swap', 'bolt');
const crateAt = (match, x, z) => match.destructibles.find((d) => d.kind === 'crate' && Math.abs(d.x - x) < 0.01 && Math.abs(d.z - z) < 0.01);
const topOf = (crate) => ({ x: crate.x, y: crate.y + crate.size[1] - 0.1, z: crate.z });

test('swap trades places with a crate in the open', () => {
  const match = duel({ a: SWAP });
  const a = match.players[0];
  const crate = crateAt(match, -9, -5);
  place(a, -13, -5);
  tap(match, 0, BTN.SKILL1, topOf(crate));
  assert.deepEqual([a.x, a.z], [-9, -5]);
  assert.deepEqual([crate.x, crate.z], [-13, -5]);
  assert.ok(near(CONFIG.mp - a.mp, CONFIG.swap.cost, 0.3));
  assert.ok(a.cd[0] > 0);
});

test('a crate behind a full wall cannot be swapped and costs nothing', () => {
  const match = duel({ a: SWAP });
  const a = match.players[0];
  const crate = crateAt(match, 3, 1.5);
  place(a, -4, 1.5);
  const mp = a.mp;
  tap(match, 0, BTN.SKILL1, topOf(crate));
  assert.deepEqual([a.x, a.z], [-4, 1.5]);
  assert.ok(a.mp >= mp);
  assert.equal(a.cd[0], 0);
});

test('a crate behind a low wall is out of sight standing, but swappable from the top of a jump', () => {
  const match = duel({ a: SWAP });
  const a = match.players[0];
  const crate = crateAt(match, -3, -1.5);
  place(a, -8.2, -1.5);
  tap(match, 0, BTN.SKILL1, topOf(crate));
  assert.equal(a.x, -8.2, 'standing: the low wall hides it');

  tap(match, 0, BTN.JUMP, topOf(crate));
  run(match, 0.22);
  assert.ok(a.y > 0.7);
  tap(match, 0, BTN.SKILL1, topOf(crate));
  assert.deepEqual([a.x, a.z], [-3, -1.5]);
  assert.ok(crate.x === -8.2 && crate.y > 0, 'the crate appears where the caster was, in mid-air');
  run(match, 1);
  assert.equal(crate.y, 0, 'and falls to the ground');
});

test('swapping into a gap the caster does not fit in fails as a whole', () => {
  const match = duel({ a: SWAP });
  const a = match.players[0];
  const crate = crateAt(match, -11, 9);
  place(a, -11, 6);
  const mp = a.mp;
  tap(match, 0, BTN.SKILL1, topOf(crate));
  assert.deepEqual([a.x, a.z, crate.x, crate.z], [-11, 6, -11, 9]);
  assert.ok(a.mp >= mp);
});

test('swapping with an enemy takes a mark time and then exchanges both positions', () => {
  const match = duel({ a: SWAP, gap: 6 });
  const [a, b] = match.players;
  tap(match, 0, BTN.SKILL1);
  assert.equal(a.mark?.target, 1);
  assert.equal(a.x, -13, 'not yet');
  run(match, CONFIG.swap.markTime);
  assert.deepEqual([a.x, b.x], [-7, -13]);
  assert.equal(a.mark, null);
});

test('breaking line of sight during the mark cancels the swap, but mana and cooldown are spent', () => {
  const match = duel({ a: SWAP, gap: 6 });
  const [a, b] = match.players;
  tap(match, 0, BTN.SKILL1);
  place(b, 5, 5);
  run(match, CONFIG.swap.markTime + 0.2);
  assert.deepEqual([a.x, a.z, b.x, b.z], [-13, -7.5, 5, 5]);
  assert.ok(a.mp < CONFIG.mp - CONFIG.swap.cost + 3);
  assert.ok(a.cd[0] > 0);
});

test('blocking does not stop a swap', () => {
  const match = duel({ a: SWAP, gap: 6 });
  hold(match, 1, { btn: BTN.BLOCK });
  tap(match, 0, BTN.SKILL1);
  run(match, CONFIG.swap.markTime);
  assert.equal(match.players[0].x, -7);
});

test('swap has no range limit: a fighter seen from the far end of the yard can be traded with', () => {
  const match = duel({ a: SWAP, gap: 23 });
  const [a, b] = match.players;
  tap(match, 0, BTN.SKILL1);
  assert.equal(a.mark?.target, 1);
  run(match, CONFIG.swap.markTime);
  assert.deepEqual([a.x, b.x], [10, -13]);
});

// ---- 4. ranged and close exchanges ----------------------------------------------------------

// Two a side on the open strip: slots 0 and 1 are teammates, slot 2 the nearest enemy.
function squad() {
  const kit = loadout('bolt', 'siphon');
  const match = new Match({ stageId: 'courtyard', entrants: [0, 0, 1, 1].map((team) => ({ team, loadout: kit })) });
  for (let i = 0; i < COUNTDOWN_TICKS; i++) match.step();
  [[-13, -7.5], [-11.8, -7.5], [-5, -7.5], [10, 12]].forEach(([x, z], slot) => place(match.players[slot], x, z));
  hold(match, 0);
  match.step();
  return match;
}

test('attacks do not tell friend from foe: a swing or a bolt hits the teammate in its way', () => {
  const punched = squad();
  hold(punched, 0, { btn: BTN.MELEE });
  run(punched, CONFIG.melee.interval - 0.05);
  assert.equal(punched.players[1].hp, CONFIG.hp - CONFIG.melee.damage);

  const shot = squad();
  const [a, mate, foe] = shot.players;
  place(mate, -9, -7.5);
  tap(shot, 0, BTN.SKILL1);
  while (shot.bolts.length) shot.step();
  assert.equal(mate.hp, CONFIG.hp - CONFIG.bolt.damage);
  assert.equal(foe.hp, CONFIG.hp, 'the bolt stopped at the first fighter');
  assert.equal(a.hp, CONFIG.hp, 'leaving its caster is not a hit');
});

test('a bolt hurts its own caster once it has flown clear and they get in front of it', () => {
  const match = duel({ gap: 12 });
  const a = match.players[0];
  tap(match, 0, BTN.SKILL1);
  run(match, 0.05);
  place(a, -11, -7.5);
  while (match.bolts.length) match.step();
  assert.equal(a.hp, CONFIG.hp - CONFIG.bolt.damage);
  assert.equal(match.players[1].hp, CONFIG.hp);
});

test('a bolt hits for its damage, costs balance when blocked, and is stopped by a wall', () => {
  const open = duel();
  tap(open, 0, BTN.SKILL1);
  while (open.bolts.length) open.step();
  assert.equal(open.players[1].hp, CONFIG.hp - CONFIG.bolt.damage);

  const guarded = duel();
  hold(guarded, 1, { btn: BTN.BLOCK });
  tap(guarded, 0, BTN.SKILL1);
  while (guarded.bolts.length) guarded.step();
  assert.equal(guarded.players[1].hp, CONFIG.hp);
  assert.equal(guarded.players[1].balance, CONFIG.balance - CONFIG.bolt.balanceCost);

  const walled = duel();
  place(walled.players[0], -4, 4.5);
  place(walled.players[1], 4, 4.5);
  tap(walled, 0, BTN.SKILL1);
  while (walled.bolts.length) walled.step();
  assert.equal(walled.players[1].hp, CONFIG.hp);
});

test('bolts chip breakable walls and one bolt only ever hits one thing', () => {
  const match = duel();
  const [a, b] = match.players;
  place(a, -7.5, 8);
  place(b, -7.5, 2);
  tap(match, 0, BTN.SKILL1);
  while (match.bolts.length) match.step();
  const wall = match.destructibles.find((d) => d.kind === 'wall' && !d.indestructible && d.z === 4);
  assert.equal(wall.parts.filter((p) => p.hp < p.maxHp).length, 1);
  assert.equal(b.hp, CONFIG.hp);
});

test('taking a bolt does not stop a fighter from closing in', () => {
  const match = duel({ gap: 8 });
  const b = match.players[1];
  hold(match, 1, { f: 1 });
  tap(match, 0, BTN.SKILL1);
  const x = b.x;
  run(match, 1);
  assert.equal(b.hp, CONFIG.hp - CONFIG.bolt.damage);
  assert.ok(near(x - b.x, CONFIG.move.speed, 0.1), 'no knockback or stun');
});

test('siphon moves mana from a close, visible enemy at half efficiency and ignores block', () => {
  const match = duel({ gap: 1.5 });
  const [a, b] = match.players;
  a.mp = 20;
  hold(match, 1, { btn: BTN.BLOCK });
  hold(match, 0, { btn: BTN.SKILL2 });
  run(match, CONFIG.siphon.windup);
  assert.equal(b.mp, CONFIG.mp, 'nothing during the wind-up');
  run(match, 1);
  // The victim keeps regenerating naturally; only the caster's regen pauses.
  assert.ok(near(CONFIG.mp - b.mp, CONFIG.siphon.drainPerSec - CONFIG.mpRegen, 0.4));
  assert.ok(near(a.mp, 20 - CONFIG.siphon.cost + CONFIG.siphon.drainPerSec * CONFIG.siphon.gainRatio, 0.3));
  assert.equal(b.hp, CONFIG.hp);

  run(match, CONFIG.siphon.maxChannel - 1 + 0.1);
  assert.equal(a.siphon, null, 'channel is capped');
  assert.ok(near(a.mp, 20 - CONFIG.siphon.cost + CONFIG.siphon.drainPerSec * CONFIG.siphon.maxChannel * CONFIG.siphon.gainRatio, 0.6));
  assert.ok(a.cd[1] > 0);
});

test('siphon needs range and sight, and releasing the key stops it', () => {
  const far = duel({ gap: CONFIG.siphon.range + 0.5 });
  hold(far, 0, { btn: BTN.SKILL2 });
  run(far, 1);
  assert.equal(far.players[1].mp, CONFIG.mp);
  assert.ok(far.players[0].mp >= CONFIG.mp - 0.01, 'no charge for an illegal target');

  const sip = duel({ gap: 1.5 });
  hold(sip, 0, { btn: BTN.SKILL2 });
  run(sip, CONFIG.siphon.windup + 0.2);
  hold(sip, 0);
  const mp = sip.players[1].mp;
  assert.ok(mp < CONFIG.mp);
  run(sip, 1);
  assert.ok(sip.players[1].mp >= mp, 'stopped on release');

  const escape = duel({ gap: 1.5 });
  hold(escape, 0, { btn: BTN.SKILL2 });
  run(escape, CONFIG.siphon.windup + 0.2);
  place(escape.players[1], -13 + CONFIG.siphon.range + 1, -7.5);
  escape.step();
  assert.equal(escape.players[0].siphon, null);
});

test('a punch interrupts a siphon', () => {
  const match = duel({ gap: 1.2 });
  const [a, b] = match.players;
  hold(match, 0, { btn: BTN.SKILL2 });
  run(match, CONFIG.siphon.windup + 0.1);
  hold(match, 1, { btn: BTN.MELEE });
  run(match, 0.3);
  assert.equal(a.siphon, null);
  assert.equal(a.hp, CONFIG.hp - CONFIG.melee.damage);
  const mp = b.mp;
  run(match, 0.5);
  assert.ok(b.mp >= mp);
});

test('an empty target yields nothing', () => {
  const match = duel({ gap: 1.5 });
  const [a, b] = match.players;
  b.mp = 0;
  b.loadout = loadout('bolt', 'siphon', 'parry');
  a.mp = 50;
  hold(match, 0, { btn: BTN.SKILL2 });
  match.step();
  assert.equal(a.siphon, null);

  b.mp = 2;
  run(match, 0.05);
  tap(match, 0, 0);
  hold(match, 0, { btn: BTN.SKILL2 });
  run(match, CONFIG.siphon.windup + 1);
  assert.equal(a.siphon, null, 'ends when the target runs dry');
  assert.ok(a.mp < 50 + 4, 'gain is bounded by what the target actually had');
});

// ---- 5. passives and restart ----------------------------------------------------------------

test('eco: cheaper casts and faster natural regen', () => {
  const [plain, eco] = ['parry', 'eco'].map((passive) => {
    const match = duel({ a: loadout('bolt', 'siphon', passive) });
    const a = match.players[0];
    a.mp = 50;
    tap(match, 0, BTN.SKILL1);
    const spent = 50 - a.mp;
    a.mp = 50;
    run(match, 5);
    return { spent, gained: a.mp - 50 };
  });
  assert.ok(near(eco.spent / plain.spent, CONFIG.passives.eco.costFactor, 0.02));
  assert.ok(near(eco.gained / plain.gained, CONFIG.passives.eco.regenFactor, 0.01));
});

test('regen: starts after the out-of-combat delay and a hit resets it', () => {
  const match = duel({ b: loadout('bolt', 'siphon', 'regen') });
  const b = match.players[1];
  tap(match, 0, BTN.SKILL1);
  while (match.bolts.length) match.step();
  const hp = b.hp;
  run(match, CONFIG.passives.regen.delay - 0.2);
  assert.equal(b.hp, hp);
  run(match, 1.2);
  assert.ok(near(b.hp - hp, CONFIG.passives.regen.hpPerSec, 0.2));

  const none = duel({ b: loadout('bolt', 'siphon', 'eco') });
  none.players[1].hp = 50;
  run(none, 10);
  assert.equal(none.players[1].hp, 50);
});

test('parry: a block raised just in time costs half balance, a held guard costs full', () => {
  const cost = (passive, early) => {
    const match = duel({ gap: 1.2, a: loadout('bolt', 'siphon', 'eco'), b: loadout('bolt', 'siphon', passive) });
    const b = match.players[1];
    if (early) {
      hold(match, 1, { btn: BTN.BLOCK });
      run(match, 0.5);
    }
    hold(match, 0, { btn: BTN.MELEE });
    run(match, CONFIG.melee.startup - 0.05);
    hold(match, 0);
    hold(match, 1, { btn: BTN.BLOCK });
    run(match, 0.3);
    assert.equal(b.hp, CONFIG.hp);
    return CONFIG.balance - b.balance;
  };
  assert.equal(cost('parry', false), CONFIG.melee.balanceCost * CONFIG.passives.parry.costFactor);
  assert.equal(cost('parry', true), CONFIG.melee.balanceCost);
  assert.equal(cost('regen', false), CONFIG.melee.balanceCost);
});

test('death ends the round, clears the loser\'s magnets, and a new match starts clean', () => {
  const match = duel({ b: MAGNET, gap: 1.2 });
  const [a, b] = match.players;
  hold(match, 1, { at: ground(-10, -7.5) });
  tap(match, 1, BTN.SKILL1, ground(-10, -7.5));
  assert.equal(b.mag.balls.filter(Boolean).length, 1);
  b.hp = 5;
  tap(match, 0, BTN.MELEE);
  run(match, 0.3);
  assert.equal(match.over, true);
  assert.equal(match.winner, 0);
  assert.deepEqual(b.mag.balls, [null, null]);
  const tick = match.tick;
  run(match, 1);
  assert.equal(match.tick, tick, 'a finished match no longer advances');

  const fresh = duel();
  assert.ok(fresh.players.every((p) => p.hp === CONFIG.hp && p.mp === CONFIG.mp && p.balance === CONFIG.balance && p.cd.every((c) => c === 0)));
  assert.equal(fresh.bolts.length, 0);
  assert.ok(fresh.destructibles.every((d) => d.parts.every((p) => p.hp === p.maxHp)));
  assert.ok(a.hp > 0);
});

test('both fighters falling in the same step is a draw', () => {
  const match = duel({ gap: 1.2 });
  match.players[0].hp = 5;
  match.players[1].hp = 5;
  hold(match, 0, { btn: BTN.MELEE });
  hold(match, 1, { btn: BTN.MELEE });
  run(match, 0.3);
  assert.equal(match.over, true);
  assert.equal(match.winner, -1);
});

// ---- 6. overtime ----------------------------------------------------------------------------

// A duel one tick before the clock runs out.
function lastTick(options) {
  const match = duel(options);
  match.tick = COUNTDOWN_TICKS + CONFIG.roundSeconds * TICK_RATE - 1;
  return match;
}

test('when the clock runs out the round goes on: everyone bleeds, and a raised guard heals instead', () => {
  const match = lastTick({ a: loadout('bolt', 'siphon', 'regen') });
  const [a, b] = match.players;
  a.hp = 50;
  b.hp = 50;
  assert.equal(match.snapshot().overtime, false);
  hold(match, 1, { btn: BTN.BLOCK });
  run(match, 2);
  assert.equal(events(match, 'overtime').length, 1, 'announced once');
  assert.equal(match.over, false, 'no decision on points');
  assert.ok(near(50 - a.hp, CONFIG.overtime.drainPerSec * 2, 0.1), 'bleeding, and the regen passive does not offset it');
  assert.ok(near(b.hp - 50, CONFIG.overtime.blockHealPerSec * 2, 0.1), 'guard up: healing instead');
  const snap = match.snapshot();
  assert.ok(snap.overtime);
  assert.equal(snap.time, 0);

  a.hp = 0.1;
  run(match, 0.1);
  assert.equal(a.hp, 0);
  assert.equal(match.over, true, 'the drain can kill');
  assert.equal(match.winner, 1);
});

test('overtime: fighters who bleed out on the same tick draw, and the lower health falls first', () => {
  const level = lastTick();
  run(level, CONFIG.hp / CONFIG.overtime.drainPerSec + 1);
  assert.equal(level.over, true);
  assert.equal(level.winner, -1);

  const behind = lastTick();
  behind.players[1].hp = 40;
  run(behind, 40 / CONFIG.overtime.drainPerSec + 1);
  assert.equal(behind.winner, 0);
});
