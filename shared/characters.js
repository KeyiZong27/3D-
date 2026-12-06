// Hurtboxes are vertical capsules in fighter-local space (y0..y1 is the axis, r the radius).
// Every fighter uses the same body so matchups are decided by loadout and play, not by build.
export const BODY = {
  radius: 0.35,
  height: 1.8,
  eye: 1.6,
  chest: 1.1,
  hurtboxes: [
    { name: 'head', y0: 1.6, y1: 1.6, r: 0.18 },
    { name: 'torso', y0: 1.0, y1: 1.38, r: 0.27 },
    { name: 'legs', y0: 0.22, y1: 0.8, r: 0.22 },
  ],
};

export const TEAM_COLORS = [0xd9483b, 0x3b7dd9];
export const TEAM_NAMES = ['红队', '蓝队'];

// True when the sphere touches any hurtbox of the fighter standing at `target`.
export function hurtboxHit(sphere, target) {
  for (const hb of BODY.hurtboxes) {
    const cy = Math.min(Math.max(sphere.y, target.y + hb.y0), target.y + hb.y1);
    const dx = sphere.x - target.x;
    const dy = sphere.y - cy;
    const dz = sphere.z - target.z;
    const reach = sphere.r + hb.r;
    if (dx * dx + dy * dy + dz * dz <= reach * reach) return true;
  }
  return false;
}
