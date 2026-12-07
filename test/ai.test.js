import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TICK_RATE, COUNTDOWN_TICKS } from '../shared/constants.js';
import { CONFIG } from '../shared/config.js';
import { SKINS, DEFAULT_SKIN, isSkin } from '../shared/characters.js';
import { BOT_LOADOUTS, SKILLS } from '../shared/skills.js';
import { STAGES } from '../shared/stages.js';
import { Match } from '../shared/sim.js';
import { Bot } from '../shared/ai.js';
import { Room, Hall } from '../server/room.js';

function botMatch(stageId, count) {
  const entrants = Array.from({ length: count }, (_, slot) => ({ team: slot < count / 2 ? 0 : 1, loadout: BOT_LOADOUTS[slot % BOT_LOADOUTS.length] }));
  const match = new Match({ stageId, entrants });
  const bots = match.players.map((p) => new Bot(match, p.slot));
  const seen = new Set();
  // Overtime bleeds everyone out, so every match ends not long after the clock does.
  const limit = COUNTDOWN_TICKS + (CONFIG.roundSeconds + 120) * TICK_RATE;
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

test('2v2 runs on the same rules: a team loses when both are down', () => {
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

test('every language has the same texts, and everything the catalogues list has a name', async () => {
  const { keysOf, LANGUAGES, DEFAULT_LANGUAGE } = await import('../client/i18n.js');
  const english = keysOf('en').sort();
  assert.equal(DEFAULT_LANGUAGE, 'en');
  for (const [id] of LANGUAGES) assert.deepEqual(keysOf(id).sort(), english, id);
  const needed = [
    ...Object.keys(SKILLS).flatMap((id) => [`skill.${id}.name`, `skill.${id}.desc`]),
    ...Object.keys(STAGES).map((id) => `stage.${id}`),
    ...Object.keys(SKINS).map((id) => `skin.${id}`),
    'error.noRoom', 'team.0', 'team.1', 'mode.1v1', 'mode.2v2', 'phase.lobby', 'phase.playing', 'phase.ended',
  ];
  for (const key of needed) assert.ok(english.includes(key), key);
});

test('every look has its model and its lobby picture on disk', () => {
  assert.ok(isSkin(DEFAULT_SKIN));
  for (const skin of Object.values(SKINS)) {
    for (const file of [skin.file, `${skin.id}.png`]) {
      assert.ok(existsSync(new URL(`../client/assets/characters/${file}`, import.meta.url)), `${skin.id}: ${file}`);
    }
  }
});

test('room: a chosen look reaches everyone and the match; unknown looks are ignored; it locks once ready', () => {
  const room = new Room();
  const a = connect(room);
  assert.equal(a.last('lobby').players[0].skin, DEFAULT_SKIN);
  room.handle(a.client, { t: 'skin', id: 'michelle' });
  for (const id of ['constructor', '', 42, null]) room.handle(a.client, { t: 'skin', id });
  assert.equal(a.last('lobby').players[0].skin, 'michelle');
  assert.ok(isSkin(a.last('lobby').players[1].skin), 'the computer wears one too');

  room.handle(a.client, { t: 'loadout', loadout: LOADOUT });
  room.handle(a.client, { t: 'ready', ready: true });
  room.handle(a.client, { t: 'skin', id: 'xbot' });
  const { skins, players } = a.last('start');
  assert.equal(skins.length, players.length);
  assert.equal(skins[0], 'michelle');
  assert.ok(skins.every(isSkin));
});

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
  // Nameless seats are named by the client, in its own language, from the seat's number.
  assert.deepEqual(a.last('lobby').players.map((p) => [p.bot, p.name, p.number]), [[false, '', 1], [true, '', 2]]);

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

function visit(hall) {
  const inbox = [];
  const visitor = hall.connect((msg) => inbox.push(msg));
  return { visitor, inbox, last: (t) => inbox.findLast((m) => m.t === t), say: (msg) => hall.handle(visitor, msg) };
}

test('hall: opening a room gives it a number others can see and join; what you chose beforehand comes with you', () => {
  const hall = new Hall();
  const [a, b] = [visit(hall), visit(hall)];
  assert.deepEqual(a.last('rooms').rooms, []);
  a.say({ t: 'name', name: '  阿红  ' });
  a.say({ t: 'skin', id: 'michelle' });
  a.say({ t: 'loadout', loadout: LOADOUT });
  a.say({ t: 'create' });
  const code = a.last('lobby').room;
  assert.match(code, /^\d{4}$/);
  assert.deepEqual(a.last('lobby').players[0], { slot: 0, team: 0, bot: false, name: '阿红', number: 1, ready: false, loadout: LOADOUT, skin: 'michelle' });
  assert.deepEqual(b.last('rooms').rooms, [{ code, host: '阿红', hostNumber: 1, people: 1, seats: 2, mode: '1v1', phase: 'lobby' }]);
  assert.equal(a.inbox.filter((m) => m.t === 'rooms').length, 1, 'no room list for someone already in a room');

  b.say({ t: 'join', code: '0000' });
  assert.equal(b.last('error').code, 'noRoom');
  assert.equal(b.last('lobby'), undefined);
  b.say({ t: 'join', code: Number(code) });
  assert.deepEqual([a.last('lobby').you.slot, b.last('lobby').you.slot], [0, 1]);
  assert.equal(b.last('lobby').room, code);
  a.say({ t: 'create' });
  assert.equal(hall.rooms.size, 1, 'already in a room: cannot open another');
});

test('hall: rooms run side by side, leaving returns to the list, and an empty room is closed', () => {
  const hall = new Hall();
  const [a, b, c] = [visit(hall), visit(hall), visit(hall)];
  for (const p of [a, b]) {
    p.say({ t: 'loadout', loadout: LOADOUT });
    p.say({ t: 'create' });
  }
  assert.equal(hall.rooms.size, 2);
  assert.notEqual(a.last('lobby').room, b.last('lobby').room);

  a.say({ t: 'ready', ready: true });
  assert.equal(a.last('lobby').phase, 'playing');
  assert.equal(b.last('lobby').phase, 'lobby', 'the other room is untouched');
  assert.equal(b.last('start'), undefined);
  assert.equal(c.last('rooms').rooms.find((r) => r.code === a.last('lobby').room).phase, 'playing');
  for (let i = 0; i < COUNTDOWN_TICKS + 10; i++) hall.tick();
  assert.ok(a.last('snap').tick > COUNTDOWN_TICKS);
  assert.equal(b.last('snap'), undefined);

  b.say({ t: 'leave' });
  assert.ok(b.last('left'));
  assert.deepEqual(b.last('rooms').rooms.map((r) => r.code), [a.last('lobby').room]);
  hall.disconnect(a.visitor);
  assert.equal(hall.rooms.size, 0);
  assert.deepEqual(c.last('rooms').rooms, []);
});
