// Every first-playtest number lives here. Times are seconds, distances metres.
// Treat all of them as provisional until real playtests say otherwise.
export const CONFIG = {
  roundSeconds: 180,
  // Past the clock nobody wins on points: everyone bleeds, and a raised guard heals instead.
  overtime: { drainPerSec: 3, blockHealPerSec: 2 },

  hp: 100,
  mp: 100,
  balance: 100,
  mpRegen: 4,
  balanceRegen: 20,
  balanceRegenDelay: 2,
  balanceToReraise: 20,

  // jumpSpeed 8.2 against gravity 24 peaks at about 1.3 m: enough for a crate top or a window sill.
  move: { speed: 5.2, jumpSpeed: 8.2, sprintFactor: 1.5, crouchFactor: 0.5, blockFactor: 0.45, meleeFactor: 0.6, healFactor: 0.4, siphonFactor: 0.5 },
  // Burst of movement in the held direction (forward when standing still).
  dash: { distance: 4, time: 0.15, cooldown: 2 },

  melee: {
    damage: 10, balanceCost: 16, structureDamage: 10,
    interval: 0.5, startup: 0.12, active: 0.08,
    reach: 0.9, radius: 0.55,
  },

  heal: { windup: 0.5, mpPerSec: 10, hpPerSec: 6 },

  magnet: {
    cost: 10, range: 18, minSeparation: 1,
    // Power keeps growing while the pair charges; the only cap is the balls swelling into each other.
    baseDamage: 12, damagePerSec: 2, baseRadius: 1.5, radiusPerSec: 0.15,
    // Blasts hit structures this much harder than fighters, enough to level a house wall uncharged.
    structureFactor: 5,
    flySpeed: 14, timeout: 3, cooldown: 3,
    ballRadius: 0.3, ballGrowth: 0.05, ballHp: 7,
  },

  // No range: whatever the crosshair reaches and the eye can see.
  swap: { cost: 25, cooldown: 6, markTime: 0.35 },

  bolt: { cost: 6, cooldown: 0.7, damage: 4, balanceCost: 10, structureDamage: 7, speed: 18, radius: 0.18, range: 45 },

  siphon: { cost: 3, range: 2.5, windup: 0.35, maxChannel: 2, drainPerSec: 10, gainRatio: 0.5, cooldown: 3, coneCos: 0.5 },

  passives: {
    eco: { costFactor: 0.9, regenFactor: 1.1 },
    regen: { delay: 6, hpPerSec: 3 },
    parry: { window: 0.15, costFactor: 0.5, interval: 0.6 },
  },

  wallSegmentHp: 30,
  crateHp: 20,
  // Loose blocks left by wrecked buildings; `max` bounds how many lie around at once.
  rubble: { size: [1, 0.7, 1], hp: 20, max: 12 },
  // Dealt to anyone inside a house storey when it is flattened.
  collapseDamage: 30,
};

// Blast damage, blast radius and ball size after a magnet pair has charged for `seconds`.
export function magnetPower(seconds) {
  const m = CONFIG.magnet;
  const t = Math.max(0, seconds);
  return { damage: m.baseDamage + m.damagePerSec * t, radius: m.baseRadius + m.radiusPerSec * t, ballRadius: m.ballRadius + m.ballGrowth * t };
}
