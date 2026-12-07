import { CONFIG } from './config.js';

// Loadout catalogue. The rules live in sim.js; names and descriptions in client/i18n.js.
export const SKILLS = {
  magnet: { id: 'magnet', kind: 'active', cost: CONFIG.magnet.cost, cooldown: CONFIG.magnet.cooldown },
  swap: { id: 'swap', kind: 'active', cost: CONFIG.swap.cost, cooldown: CONFIG.swap.cooldown },
  bolt: { id: 'bolt', kind: 'active', cost: CONFIG.bolt.cost, cooldown: CONFIG.bolt.cooldown },
  siphon: { id: 'siphon', kind: 'active', cost: CONFIG.siphon.cost, cooldown: CONFIG.siphon.cooldown },
  eco: { id: 'eco', kind: 'passive' },
  regen: { id: 'regen', kind: 'passive' },
  parry: { id: 'parry', kind: 'passive' },
};

export const ACTIVE_COUNT = 2;

export function skillsOfKind(kind) {
  return Object.values(SKILLS).filter((s) => s.kind === kind);
}

const isKind = (id, kind) => typeof id === 'string' && Object.hasOwn(SKILLS, id) && SKILLS[id].kind === kind;

// Returns a normalized loadout { actives: [id, id], passive: id } or null when invalid.
export function validateLoadout(loadout) {
  if (!loadout || !Array.isArray(loadout.actives)) return null;
  const actives = loadout.actives;
  if (actives.length !== ACTIVE_COUNT || new Set(actives).size !== actives.length) return null;
  if (!actives.every((id) => isKind(id, 'active')) || !isKind(loadout.passive, 'passive')) return null;
  return { actives: [...actives], passive: loadout.passive };
}

// Fixed computer loadouts so repeated playtests face the same opponent.
export const BOT_LOADOUTS = [
  { actives: ['bolt', 'magnet'], passive: 'regen' },
  { actives: ['bolt', 'siphon'], passive: 'parry' },
  { actives: ['magnet', 'swap'], passive: 'eco' },
  { actives: ['bolt', 'swap'], passive: 'regen' },
];
