import test from 'node:test';
import assert from 'node:assert/strict';
import { TICK_RATE, COUNTDOWN_TICKS } from '../shared/constants.js';
import { CONFIG } from '../shared/config.js';
import { BOT_LOADOUTS } from '../shared/skills.js';
import { STAGES } from '../shared/stages.js';
import { Match } from '../shared/sim.js';
import { Bot } from '../shared/ai.js';
import { Room } from '../server/room.js';

function botMatch(stageId, count) {
  const entrants = Array.from({ length: count }, (_, slot) => ({ team: slot < count / 2 ? 0 : 1, loadout: BOT_LOADOUTS[slot % BOT_LOADOUTS.length] }));
  const match = new Match({ stageId, entrants });
  const bots = match.players.map((p) => new Bot(match, p.slot));
  const seen = new Set();
  const limit = COUNTDOWN_TICKS + (CONFIG.roundSeconds + 1) * TICK_RATE;
  while (!match.over && match.tick < limit) {
    bots.forEach((bot, slot) => match.setInput(slot, bot.think()));
    match.step();
    for (const e of match.events) seen.add(e.type);
    match.events = [];
  }
  return { match, seen };
}

test('computer fighters play a full 1v1 to a result on every stage, staying inside the rules', () => {
  for (const stageId of Object.keys(STAGES)) {
    const { match, seen } = botMatch(stageId, 2);
    assert.equal(match.over, true, `${stageId} finished`);
    assert.ok(seen.has('hit'), `${stageId}: someone landed a hit`);
    for (const p of match.players) {
      assert.ok(p.mp >= 0 && p.mp <= CONFIG.mp && p.hp >= 0 && p.hp <= CONFIG.hp && p.balance >= 0 && p.balance <= CONFIG.balance);
      assert.ok(Math.abs(p.x) <= match.half && Math.abs(p.z) <= match.half && Number.isFinite(p.y));
    }
  }
});

test('on the courtyard the computer finds its way round the divider and uses its kit', () => {
  const { match, seen } = botMatch('courtyard', 2);
  assert.equal(match.reason, 'ko', 'they reached each other and fought it out');
  for (const type of ['bolt', 'magnet', 'block']) assert.ok(seen.has(type), `saw ${type}`);
});

test('2v2 runs on the same rules: no friendly fire, a team loses when both are down', () => {
  const { match, seen } = botMatch('courtyard', 4);
  assert.equal(match.over, true);
  assert.ok(seen.has('hit'));
  if (match.reason === 'ko') {
    const losers = match.players.filter((p) => p.team !== match.winner);
    assert.ok(losers.every((p) => p.hp === 0));
  }
});

function chase(start, foeAt, seconds) {
  const kit = { actives: ['siphon', 'swap'], passive: 'parry' };
  const match = new Match({ stageId: 'city', entrants: [{ team: 0, loadout: kit }, { team: 1, loadout: kit }] });
  const [bot, foe] = match.players;
  Object.assign(bot, { ...start, prevY: start.y });
  Object.assign(foe, { ...foeAt, prevY: foeAt.y });
  const brain = new Bot(match, 0);
  for (let i = 0; i < COUNTDOWN_TICKS + seconds * TICK_RATE && !match.over; i++) {
    match.setInput(0, brain.think());
    match.step();
  }
  return { bot, foe };
}

test('the computer follows a fighter upstairs and comes back down again', () => {
  const house = STAGES.city.build().find((d) => d.kind === 'house' && d.floors === 3);
  const upstairs = { x: house.x + 2 * house.front, y: 2 * house.floorHeight, z: house.z };
  const up = chase({ x: -5, y: 0, z: 0 }, upstairs, 40);
  assert.ok(up.foe.hp < CONFIG.hp, `reached the second storey and attacked (bot at y=${up.bot.y.toFixed(2)})`);
  assert.ok(Math.abs(up.bot.y - upstairs.y) < 0.3);

  const down = chase({ ...upstairs }, { x: house.x, y: 0, z: house.z + 9 * house.front }, 40);
  assert.ok(down.foe.hp < CONFIG.hp, `came down and attacked (bot at y=${down.bot.y.toFixed(2)})`);
});

function connect(room) {
  const inbox = [];
  const client = room.join((msg) => inbox.push(msg));
  return { client, inbox, last: (t) => inbox.findLast((m) => m.t === t) };
}
const LOADOUT = { actives: ['bolt', 'swap'], passive: 'eco' };

test('room: a lone player readies up and fights the computer; restart gives a clean match', () => {
  const room = new Room();
  const a = connect(room);
  room.handle(a.client, { t: 'ready', ready: true });
  assert.equal(room.phase, 'lobby', 'cannot ready without a loadout');
  room.handle(a.client, { t: 'loadout', loadout: LOADOUT });
  room.handle(a.client, { t: 'ready', ready: true });
  assert.equal(room.phase, 'playing');
  const start = a.last('start');
  assert.deepEqual(start.players.map((p) => p.team), [0, 1]);
  assert.deepEqual(start.players[0].loadout, LOADOUT);
  assert.equal(start.names[1], '电脑2');

  room.handle(a.client, { t: 'input', f: 1, s: 0, yaw: Math.PI / 2, pitch: 0, btn: 0 });
  for (let i = 0; i < COUNTDOWN_TICKS + 60; i++) room.tick();
  assert.ok(a.last('snap').players[0].x > start.players[0].x, 'input moves the fighter');

  room.match.players[0].hp = 0;
  room.match.finish(1, 'ko');
  room.tick();
  assert.equal(a.last('end').winner, 1);
  assert.equal(room.phase, 'ended');

  room.handle(a.client, { t: 'again' });
  assert.equal(room.phase, 'playing');
  const again = a.last('start');
  assert.ok(again.players.every((p) => p.hp === CONFIG.hp && p.mp === CONFIG.mp) && again.magnets.length === 0 && again.bolts.length === 0);

  room.match.finish(0, 'ko');
  room.tick();
  room.handle(a.client, { t: 'lobby' });
  assert.equal(room.phase, 'lobby');
  assert.equal(a.last('lobby').players[0].ready, false);
});

test('room: two humans oppose each other, 2v2 seats them on different teams, and a leaver is replaced by the computer', () => {
  const room = new Room();
  const [a, b] = [connect(room), connect(room)];
  assert.deepEqual([a.last('lobby').you.slot, b.last('lobby').you.slot], [0, 1]);
  room.handle(b.client, { t: 'mode', mode: '2v2' });
  assert.equal(room.mode, '1v1', 'only the host changes the mode');
  room.handle(a.client, { t: 'mode', mode: '2v2' });
  assert.deepEqual([a.last('lobby').you.slot, b.last('lobby').you.slot], [0, 2]);
  assert.deepEqual(a.last('lobby').players.map((p) => [p.team, p.bot]), [[0, false], [0, true], [1, false], [1, true]]);

  for (const p of [a, b]) {
    room.handle(p.client, { t: 'loadout', loadout: LOADOUT });
    room.handle(p.client, { t: 'ready', ready: true });
  }
  assert.equal(room.phase, 'playing');
  assert.equal(room.bots.size, 2);
  room.leave(b.client);
  assert.equal(room.phase, 'playing');
  assert.equal(room.bots.size, 3);
  room.leave(a.client);
  assert.equal(room.phase, 'lobby');
});
