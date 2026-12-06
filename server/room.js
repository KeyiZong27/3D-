import { SNAPSHOT_EVERY, BTN_MASK } from '../shared/constants.js';
import { validateLoadout, BOT_LOADOUTS } from '../shared/skills.js';
import { STAGES, DEFAULT_STAGE } from '../shared/stages.js';
import { Match } from '../shared/sim.js';
import { Bot } from '../shared/ai.js';

const MAX_NAME = 16;
// Seating order per mode. In 2v2 the second human sits on the other team.
const MODES = { '1v1': [0, 1], '2v2': [0, 2, 1, 3] };

// One lobby + match for everyone connected to this server. Humans take fighter seats in
// join order, later ones spectate; every empty seat is played by the computer.
export class Room {
  constructor() {
    this.clients = new Map();
    this.mode = '1v1';
    this.slots = [null, null];
    this.phase = 'lobby';
    this.stageId = DEFAULT_STAGE;
    this.match = null;
    this.bots = new Map();
    this.nextId = 1;
  }

  join(send) {
    const client = { id: this.nextId++, name: '', slot: -1, loadout: null, ready: false, send };
    client.name = `玩家${client.id}`;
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
        const name = typeof msg.name === 'string' ? msg.name.trim().slice(0, MAX_NAME) : '';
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
    return { t: 'start', ...this.match.fullState(), names: this.slots.map((c, slot) => c?.name ?? `电脑${slot + 1}`) };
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
      name: c?.name ?? `电脑${slot + 1}`,
      ready: c?.ready ?? true,
      loadout: c ? c.loadout : BOT_LOADOUTS[slot % BOT_LOADOUTS.length],
    }));
    const spectators = [...this.clients.values()].filter((c) => c.slot < 0).length;
    const host = this.host();
    for (const c of this.clients.values()) {
      c.send({ t: 'lobby', phase: this.phase, mode: this.mode, stage: this.stageId, players, spectators, you: { id: c.id, slot: c.slot, host: c === host } });
    }
  }
}
