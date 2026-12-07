import { BODY, heightOf } from './characters.js';

// Geometry queries over the current scene. Movement, bolts, magnets, siphon line of sight and
// swap targeting all go through these, so they always agree on what is solid right now.
const EPS = 0.02;

export function boxOf(dest, part) {
  const b = part.box;
  return {
    x0: dest.x + b.cx - b.hx, x1: dest.x + b.cx + b.hx,
    y0: dest.y + b.cy - b.hy, y1: dest.y + b.cy + b.hy,
    z0: dest.z + b.cz - b.hz, z1: dest.z + b.cz + b.hz,
  };
}

export function bodyBox(p) {
  return { x0: p.x - BODY.radius, x1: p.x + BODY.radius, y0: p.y, y1: p.y + heightOf(p), z0: p.z - BODY.radius, z1: p.z + BODY.radius };
}

// Segment from `a` along `d` (full delta) against a box. Returns the entry/exit fractions and
// the face normal at entry, or null when it misses.
export function segmentBox(a, d, box) {
  let enter = 0;
  let exit = 1;
  let axis = -1;
  let sign = 0;
  const lo = [box.x0, box.y0, box.z0];
  const hi = [box.x1, box.y1, box.z1];
  const o = [a.x, a.y, a.z];
  const delta = [d.x, d.y, d.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(delta[i]) < 1e-12) {
      if (o[i] < lo[i] || o[i] > hi[i]) return null;
      continue;
    }
    let near = (lo[i] - o[i]) / delta[i];
    let far = (hi[i] - o[i]) / delta[i];
    let s = -1;
    if (near > far) { [near, far] = [far, near]; s = 1; }
    if (near > enter) { enter = near; axis = i; sign = s; }
    if (far < exit) exit = far;
    if (enter > exit) return null;
  }
  return { enter, exit, nx: axis === 0 ? sign : 0, ny: axis === 1 ? sign : 0, nz: axis === 2 ? sign : 0 };
}

function* solids(world, ignoreDest) {
  for (const dest of world.destructibles) {
    if (dest.id === ignoreDest) continue;
    for (let i = 0; i < dest.parts.length; i++) {
      if (dest.parts[i].solid) yield [dest, i, boxOf(dest, dest.parts[i])];
    }
  }
}

// True when a solid stands between the two points.
export function blocked(world, a, b, ignoreDest = -1) {
  const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  for (const [, , box] of solids(world, ignoreDest)) if (segmentBox(a, d, box)) return true;
  return false;
}

// First thing a ray meets: ground, a solid part, or (optionally) one of `players`.
// Anything the ray has already left before `minDist` is skipped.
export function raycast(world, origin, dir, maxDist, { minDist = 0, players = [], ignoreDest = -1 } = {}) {
  const d = { x: dir.x * maxDist, y: dir.y * maxDist, z: dir.z * maxDist };
  let best = { dist: maxDist, type: 'none', nx: 0, ny: 0, nz: 0 };
  const consider = (hit, extra) => {
    if (!hit || hit.exit * maxDist < minDist) return;
    const dist = Math.max(hit.enter * maxDist, minDist);
    if (dist < best.dist) best = { dist, nx: hit.nx, ny: hit.ny, nz: hit.nz, ...extra };
  };
  if (dir.y < -1e-9) {
    const dist = -origin.y / dir.y;
    if (dist >= minDist && dist < best.dist) best = { dist, type: 'ground', nx: 0, ny: 1, nz: 0 };
  }
  for (const [dest, index, box] of solids(world, ignoreDest)) consider(segmentBox(origin, d, box), { type: 'part', dest, index });
  for (const player of players) consider(segmentBox(origin, d, bodyBox(player)), { type: 'player', player });
  best.x = origin.x + dir.x * best.dist;
  best.y = origin.y + dir.y * best.dist;
  best.z = origin.z + dir.z * best.dist;
  return best;
}

const overlaps = (a, b) => a.x0 < b.x1 - EPS && a.x1 > b.x0 + EPS && a.y0 < b.y1 - EPS && a.y1 > b.y0 + EPS && a.z0 < b.z1 - EPS && a.z1 > b.z0 + EPS;

// True when no solid overlaps the box. Arena bounds and fighters are not considered.
export function boxClear(world, box, ignoreDest = -1) {
  for (const [, , solid] of solids(world, ignoreDest)) if (overlaps(box, solid)) return false;
  return true;
}

// True when the box touches no solid, no listed fighter, and lies inside the arena.
export function boxFree(world, box, { ignoreDest = -1, players = [] } = {}) {
  if (box.x0 < -world.half || box.x1 > world.half || box.z0 < -world.half || box.z1 > world.half) return false;
  if (!boxClear(world, box, ignoreDest)) return false;
  for (const player of players) if (overlaps(box, bodyBox(player))) return false;
  return true;
}

export function pointInSolid(world, p, ignoreDest = -1) {
  for (const [, , b] of solids(world, ignoreDest)) {
    if (p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1 && p.z > b.z0 && p.z < b.z1) return true;
  }
  return false;
}

// Height of the highest surface under a footprint that is not above `y`.
export function supportHeight(world, box, ignoreDest = -1) {
  let top = 0;
  for (const [, , solid] of solids(world, ignoreDest)) {
    if (box.x0 < solid.x1 - EPS && box.x1 > solid.x0 + EPS && box.z0 < solid.z1 - EPS && box.z1 > solid.z0 + EPS && solid.y1 <= box.y0 + 0.05) {
      top = Math.max(top, solid.y1);
    }
  }
  return top;
}
