import { SNAPSHOT_EVERY, BTN_MASK } from '../shared/constants.js';
import { validateLoadout, BOT_LOADOUTS } from '../shared/skills.js';
import { STAGES, DEFAULT_STAGE } from '../shared/stages.js';
import { Match } from '../shared/sim.js';
import { Bot } from '../shared/ai.js';
import { SKINS, DEFAULT_SKIN, isSkin } from '../shared/characters.js';

const MAX_NAME = 16;
const cleanName = (value) => (typeof value === 'string' ? value.trim().slice(0, MAX_NAME) : '');
// Seating order per mode. In 2v2 the second human sits on the other team.
const MODES = { '1v1': [0, 1], '2v2': [0, 2, 1, 3] };
// Computer fighters wear a fixed look per seat, so a match does not look like four clones.
const SKIN_IDS = Object.keys(SKINS);
const botSkin = (slot) => SKIN_IDS[(slot + 1) % SKIN_IDS.length];

// One lobby + match for everyone in the room. Humans take fighter seats in
// join order, later ones spectate; every empty seat is played by the computer.
export class Room {
  constructor(code = '') {
    this.code = code;
    this.clients = new Map();
    this.mode = '1v1';
    this.slots = [null, null];
    this.phase = 'lobby';
    this.stageId = DEFAULT_STAGE;
    this.match = null;
    this.bots = new Map();
    this.nextId = 1;
  }

  // `profile` carries what the player already chose before entering (name, look, loadout).
  // An empty name means "not chosen": clients show "Player <id>" in their own language.
  join(send, profile = {}) {
    const client = { id: this.nextId++, name: profile.name || '', slot: -1, loadout: profile.loadout ?? null, skin: profile.skin ?? DEFAULT_SKIN, ready: false, send };
    this.clients.set(client.id, client);
    if (this.phase === 'lobby') this.fillSlots();
    client.send({ t: 'welcome', id: client.id });
    this.broadcastLobby();
    if (this.match) client.send(this.startMessage());
    return client;
  }

  leave(client) {
    if (!this.clients.delete(client.id)) return;
    if (client.slot >= 0) {
      this.slots[client.slot] = null;
      if (this.phase !== 'lobby') {
        // The computer takes over a seat that empties mid-match; with nobody left it just ends.
        if (this.slots.some(Boolean)) this.bots.set(client.slot, new Bot(this.match, client.slot));
        else this.toLobby();
      }
    }
    client.slot = -1;
    if (this.phase === 'lobby') this.fillSlots();
    this.broadcastLobby();
  }

  fillSlots() {
    for (const slot of MODES[this.mode]) {
      if (this.slots[slot]) continue;
      const waiting = [...this.clients.values()].find((c) => c.slot < 0);
      if (!waiting) return;
      waiting.slot = slot;
      waiting.ready = false;
      this.slots[slot] = waiting;
    }
  }

  host() {
    return [...this.clients.values()].find((c) => c.slot >= 0) ?? null;
  }

  handle(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    const seated = client.slot >= 0;
    switch (msg.t) {
      case 'name': {
        const name = cleanName(msg.name);
        if (name) client.name = name;
        this.broadcastLobby();
        break;
      }
      case 'stage':
        if (this.phase === 'lobby' && client === this.host() && Object.hasOwn(STAGES, msg.id)) {
          this.stageId = msg.id;
          this.broadcastLobby();
        }
        break;
      case 'mode':
        if (this.phase === 'lobby' && client === this.host() && Object.hasOwn(MODES, msg.mode) && msg.mode !== this.mode) {
          this.mode = msg.mode;
          for (const c of this.clients.values()) {
            c.slot = -1;
            c.ready = false;
          }
          this.slots = MODES[this.mode].map(() => null);
          this.fillSlots();
          this.broadcastLobby();
        }
        break;
      case 'loadout':
        // Spectators may pick too, so they are set up when they get a seat.
        if (!client.ready) {
          client.loadout = validateLoadout(msg.loadout);
          this.broadcastLobby();
        }
        break;
      case 'skin':
        if (!client.ready && isSkin(msg.id)) {
          client.skin = msg.id;
          this.broadcastLobby();
        }
        break;
      case 'ready':
        if (this.phase === 'lobby' && seated) {
          client.ready = Boolean(msg.ready) && client.loadout !== null;
          this.broadcastLobby();
          this.tryStart();
        }
        break;
      case 'input':
        if (this.phase === 'playing' && seated) {
          const num = (v, lo, hi) => (Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : 0);
          this.match.setInput(client.slot, {
            f: num(msg.f, -1, 1), s: num(msg.s, -1, 1),
            yaw: num(msg.yaw, -1e4, 1e4), pitch: num(msg.pitch, -2, 2),
            btn: (msg.btn | 0) & BTN_MASK,
          });
        }
        break;
      case 'again':
        if (this.phase === 'ended' && seated) this.startMatch();
        break;
      case 'lobby':
        if (this.phase === 'ended' && seated) {
          this.toLobby();
          this.broadcastLobby();
        }
        break;
    }
  }

  tryStart() {
    const humans = this.slots.filter(Boolean);
    if (humans.length && humans.every((c) => c.ready)) this.startMatch();
  }

  startMatch() {
    const entrants = this.slots.map((c, slot) => ({
      team: slot < this.slots.length / 2 ? 0 : 1,
      loadout: c?.loadout ?? BOT_LOADOUTS[slot % BOT_LOADOUTS.length],
    }));
    this.match = new Match({ stageId: this.stageId, entrants });
    this.bots = new Map();
    this.slots.forEach((c, slot) => {
      if (!c) this.bots.set(slot, new Bot(this.match, slot));
    });
    this.phase = 'playing';
    this.broadcastLobby();
    this.broadcast(this.startMessage());
  }

  startMessage() {
    return {
      t: 'start',
      ...this.match.fullState(),
      skins: this.slots.map((c, slot) => c?.skin ?? botSkin(slot)),
    };
  }

  toLobby() {
    this.match = null;
    this.bots = new Map();
    this.phase = 'lobby';
    for (const c of this.clients.values()) c.ready = false;
    this.fillSlots();
  }

  // Call at TICK_RATE.
  tick() {
    if (this.phase !== 'playing') return;
    for (const [slot, bot] of this.bots) this.match.setInput(slot, bot.think());
    this.match.step();
    if (this.match.tick % SNAPSHOT_EVERY === 0 || this.match.over) this.broadcast(this.match.snapshot());
    if (this.match.over) {
      this.phase = 'ended';
      this.broadcast({ t: 'end', winner: this.match.winner, reason: this.match.reason });
      this.broadcastLobby();
    }
  }

  broadcast(msg) {
    for (const c of this.clients.values()) c.send(msg);
  }

  broadcastLobby() {
    const players = this.slots.map((c, slot) => ({
      slot,
      team: slot < this.slots.length / 2 ? 0 : 1,
      bot: !c,
      // `number` is what a nameless seat is called by: the player's number, or the seat for a computer.
      name: c?.name ?? '',
      number: c ? c.id : slot + 1,
      ready: c?.ready ?? true,
      loadout: c ? c.loadout : BOT_LOADOUTS[slot % BOT_LOADOUTS.length],
      skin: c ? c.skin : botSkin(slot),
    }));
    const spectators = [...this.clients.values()].filter((c) => c.slot < 0).length;
    const host = this.host();
    for (const c of this.clients.values()) {
      c.send({ t: 'lobby', room: this.code, phase: this.phase, mode: this.mode, stage: this.stageId, players, spectators, you: { id: c.id, slot: c.slot, host: c === host } });
    }
  }
}

const LIST_EVERY_TICKS = 60;

// Everyone connected to the server. Outside a room a visitor sees the list of rooms and can
// open or join one; inside, the room handles them. A room disappears when its last human leaves.
export class Hall {
  constructor() {
    this.rooms = new Map();
    this.visitors = new Set();
    this.listed = '[]';
    this.ticks = 0;
  }

  connect(send) {
    const visitor = { send, name: '', skin: DEFAULT_SKIN, loadout: null, room: null, client: null };
    this.visitors.add(visitor);
    send({ t: 'rooms', rooms: this.summary() });
    return visitor;
  }

  disconnect(visitor) {
    this.exit(visitor);
    this.visitors.delete(visitor);
    this.announce();
  }

  handle(visitor, msg) {
    if (!msg || typeof msg !== 'object') return;
    // Name, look and loadout belong to the visitor, so they carry over from room to room.
    if (msg.t === 'name') visitor.name = cleanName(msg.name) || visitor.name;
    else if (msg.t === 'skin' && isSkin(msg.id)) visitor.skin = msg.id;
    else if (msg.t === 'loadout') visitor.loadout = validateLoadout(msg.loadout);

    if (msg.t === 'create') {
      if (!visitor.room) this.enter(visitor, this.open());
    } else if (msg.t === 'join') {
      const room = this.rooms.get(String(msg.code));
      if (visitor.room) return;
      if (room) this.enter(visitor, room);
      else visitor.send({ t: 'error', code: 'noRoom' });
    } else if (msg.t === 'leave') {
      if (!visitor.room) return;
      this.exit(visitor);
      visitor.send({ t: 'left' });
      visitor.send({ t: 'rooms', rooms: this.summary() });
    } else {
      visitor.room?.handle(visitor.client, msg);
    }
    this.announce();
  }

  open() {
    let code;
    do code = String(1000 + Math.floor(Math.random() * 9000));
    while (this.rooms.has(code));
    const room = new Room(code);
    this.rooms.set(code, room);
    return room;
  }

  enter(visitor, room) {
    visitor.room = room;
    visitor.client = room.join(visitor.send, { name: visitor.name, skin: visitor.skin, loadout: visitor.loadout });
  }

  exit(visitor) {
    const room = visitor.room;
    if (!room) return;
    room.leave(visitor.client);
    if (!room.clients.size) this.rooms.delete(room.code);
    visitor.room = null;
    visitor.client = null;
  }

  summary() {
    return [...this.rooms.values()].map((room) => {
      const host = room.host();
      return { code: room.code, host: host?.name ?? '', hostNumber: host?.id ?? 0, people: room.clients.size, seats: room.slots.length, mode: room.mode, phase: room.phase };
    });
  }

  // Tells visitors who are still choosing a room whenever the list has changed.
  announce() {
    const rooms = this.summary();
    const key = JSON.stringify(rooms);
    if (key === this.listed) return;
    this.listed = key;
    for (const visitor of this.visitors) if (!visitor.room) visitor.send({ t: 'rooms', rooms });
  }

  // Call at TICK_RATE.
  tick() {
    for (const room of this.rooms.values()) room.tick();
    // Matches start and end inside rooms, so the list is re-checked now and then.
    if (++this.ticks % LIST_EVERY_TICKS === 0) this.announce();
  }
}
