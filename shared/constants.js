export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const SNAPSHOT_EVERY = 2;
export const COUNTDOWN_TICKS = 3 * TICK_RATE;
export const GRAVITY = 24;

export const BTN = {
  MELEE: 1,
  BLOCK: 2,
  JUMP: 4,
  SKILL1: 8,
  SKILL2: 16,
  HEAL: 32,
  SPRINT: 64,
  DASH: 128,
  CROUCH: 256,
};
export const BTN_MASK = 511;
export const MAX_PITCH = 1.3;

export const DEFAULT_PORT = 3000;
