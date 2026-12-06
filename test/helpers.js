import { BTN, COUNTDOWN_TICKS, TICK_RATE } from '../shared/constants.js';
import { Match } from '../shared/sim.js';
import { aimAt, chestOf } from '../shared/aim.js';

export { BTN };

export const loadout = (a, b, passive = 'parry') => ({ actives: [a, b], passive });

export function run(match, seconds) {
  const n = Math.round(seconds * TICK_RATE);
  for (let i = 0; i < n; i++) match.step();
}

export function place(p, x, z) {
  Object.assign(p, { x, y: 0, z, prevY: 0, vy: 0, grounded: true });
}

// Sets a fighter's held input. `at` is the point under the crosshair (default: the first enemy's chest).
export function hold(match, slot, { btn = 0, f = 0, s = 0, at } = {}) {
  const p = match.players[slot];
  const target = at ?? chestOf(match.players.find((o) => o.team !== p.team));
  match.setInput(slot, { f, s, btn, ...aimAt(p, target) });
}

// Presses a button for one tick, then releases it.
export function tap(match, slot, btn, at) {
  hold(match, slot, { btn, at });
  match.step();
  hold(match, slot, { at });
}

// A 1v1 on the courtyard with both fighters moved to an open strip, `gap` metres apart, facing each other.
export function duel({ a = loadout('bolt', 'siphon'), b = loadout('bolt', 'siphon'), gap = 6 } = {}) {
  const match = new Match({ stageId: 'courtyard', entrants: [{ team: 0, loadout: a }, { team: 1, loadout: b }] });
  for (let i = 0; i < COUNTDOWN_TICKS; i++) match.step();
  place(match.players[0], -13, -7.5);
  place(match.players[1], -13 + gap, -7.5);
  hold(match, 0);
  hold(match, 1);
  match.step();
  return match;
}

export const events = (match, type) => match.events.filter((e) => e.type === type);
export const near = (actual, expected, tolerance = 0.05) => Math.abs(actual - expected) <= tolerance;
