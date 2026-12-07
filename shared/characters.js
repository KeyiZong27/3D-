// Hurtboxes are vertical capsules in fighter-local space (y0..y1 is the axis, r the radius).
// Every fighter uses the same body so matchups are decided by loadout and play, not by build.
export const BODY = {
  radius: 0.35,
  height: 1.8,
  eye: 1.6,
  chest: 1.1,
  shoulder: 1.3,
  // Crouching squashes every height above towards the feet by this factor.
  crouch: 0.6,
  hurtboxes: [
    { name: 'head', y0: 1.6, y1: 1.6, r: 0.18 },
    { name: 'torso', y0: 1.0, y1: 1.38, r: 0.27 },
    { name: 'legs', y0: 0.22, y1: 0.8, r: 0.22 },
  ],
};

export const TEAM_COLORS = [0xd9483b, 0x3b7dd9];

// Looks a fighter can wear. Purely cosmetic: every model is scaled onto the same body and hurtboxes.
// `tinted` models are plain and take the team colour; the others keep their own textures.
// `backwards` marks a model authored facing -Z. Display names live in client/i18n.js.
export const SKINS = {
  soldier: { id: 'soldier', file: 'soldier.glb', backwards: true },
  michelle: { id: 'michelle', file: 'michelle.glb' },
  avatar: { id: 'avatar', file: 'avatar.glb' },
  xbot: { id: 'xbot', file: 'xbot.glb', tinted: true },
};
export const DEFAULT_SKIN = 'soldier';
export const isSkin = (id) => typeof id === 'string' && Object.hasOwn(SKINS, id);

export const stanceOf = (p) => (p.crouching ? BODY.crouch : 1);
export const heightOf = (p) => BODY.height * stanceOf(p);

// True when the sphere touches any hurtbox of the fighter standing at `target`.
export function hurtboxHit(sphere, target) {
  const k = stanceOf(target);
  for (const hb of BODY.hurtboxes) {
    const cy = Math.min(Math.max(sphere.y, target.y + hb.y0 * k), target.y + hb.y1 * k);
    const dx = sphere.x - target.x;
    const dy = sphere.y - cy;
    const dz = sphere.z - target.z;
    const reach = sphere.r + hb.r;
    if (dx * dx + dy * dy + dz * dz <= reach * reach) return true;
  }
  return false;
}
