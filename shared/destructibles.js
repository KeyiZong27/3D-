// A destructible is a set of parts. Each part walks through damage stages as its HP drops
// and never disappears: the final stage is a permanent remnant (rubble, stump, stubble).
//
// To add a new kind: add a STAGE_TABLE entry, a create* factory, optionally an ON_FINAL handler,
// and a matching view in client/render.js.
export const STAGE_TABLE = {
  house: { names: ['intact', 'cracked', 'rubble'], thresholds: [0.5, 0] },
  fixture: { names: ['intact', 'broken'], thresholds: [0] },
  building: { names: ['intact', 'cracked', 'breached', 'rubble'], thresholds: [0.6, 0.25, 0] },
  tree: { names: ['intact', 'damaged', 'splintered', 'felled'], thresholds: [0.66, 0.33, 0] },
  grass: { names: ['intact', 'cut'], thresholds: [0] },
  wall: { names: ['intact', 'cracked', 'rubble'], thresholds: [0.5, 0] },
  crate: { names: ['intact', 'broken'], thresholds: [0] },
};

const FALL_DAMAGE_FRACTION = 0.2;
const RUBBLE_HALF_HEIGHT = 0.25;
const STUMP_HALF_HEIGHT = 0.3;
// A house storey stands while at least this share of its piers does.
const SUPPORT_NEEDED = 0.4;
// Wreckage at least this big (cubic metres) lands as a loose block instead of just dust.
const BLOCK_VOLUME = 0.5;
const REMNANT_HALF_HEIGHT = 0.08;

export function finalStage(kind) {
  return STAGE_TABLE[kind].thresholds.length;
}

export function isFinal(dest, part) {
  return part.stage === finalStage(dest.kind);
}

function stageFor(kind, hp, maxHp) {
  const thresholds = STAGE_TABLE[kind].thresholds;
  const frac = hp / maxHp;
  for (let i = 0; i < thresholds.length; i++) if (frac > thresholds[i]) return i;
  return thresholds.length;
}

function makePart(maxHp, box, solid, extra = {}) {
  return { hp: maxHp, maxHp, stage: 0, box, solid, yaw: 0, ...extra };
}

function finish(dest) {
  dest.y = 0;
  dest.reach = Math.max(...dest.parts.map((p) => Math.hypot(Math.abs(p.box.cx) + p.box.hx, Math.abs(p.box.cz) + p.box.hz)));
  return dest;
}

export function createBuilding({ x, z, cols, floors, chunk = 3, hp = 100, tint = 0 }) {
  const [nx, nz] = cols;
  const half = chunk / 2;
  const parts = [];
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      for (let iy = 0; iy < floors; iy++) {
        const box = {
          cx: (ix - (nx - 1) / 2) * chunk, cy: half + iy * chunk, cz: (iz - (nz - 1) / 2) * chunk,
          hx: half, hy: half, hz: half,
        };
        parts.push(makePart(hp, box, true, { col: ix * nz + iz }));
      }
    }
  }
  return finish({ kind: 'building', x, z, chunk, cols, tint, parts });
}

export function createTree({ x, z, hp = 90, height = 4, variant = 0 }) {
  const box = { cx: 0, cy: height / 2, cz: 0, hx: 0.3, hy: height / 2, hz: 0.3 };
  return finish({ kind: 'tree', x, z, height, variant, parts: [makePart(hp, box, true)] });
}

export function createGrass({ x, z, hp = 5, variant = 0 }) {
  const box = { cx: 0, cy: 0.35, cz: 0, hx: 0.6, hy: 0.35, hz: 0.6 };
  return finish({ kind: 'grass', x, z, variant, parts: [makePart(hp, box, false)] });
}

// A straight wall split into independently breakable segments along `axis`.
// Indestructible walls are a single solid piece.
export function createWall({ x, z, axis, length, height, thickness = 0.5, hp = 30, indestructible = false }) {
  const count = indestructible ? 1 : Math.max(1, Math.round(length));
  const seg = length / count;
  const parts = [];
  for (let i = 0; i < count; i++) {
    const along = (i - (count - 1) / 2) * seg;
    const box = axis === 'x'
      ? { cx: along, cy: height / 2, cz: 0, hx: seg / 2, hy: height / 2, hz: thickness / 2 }
      : { cx: 0, cy: height / 2, cz: along, hx: thickness / 2, hy: height / 2, hz: seg / 2 };
    parts.push(makePart(hp, box, true));
  }
  return finish({ kind: 'wall', x, z, axis, height, indestructible, parts });
}

// Crates are movable (swap targets) and fall when unsupported. `look: 'rubble'` is the same
// thing made of masonry: a loose block left behind by a wrecked building.
export function createCrate({ x, z, size, hp = 20, swapSize = 2, look = 'crate' }) {
  const [w, h, d] = size;
  const box = { cx: 0, cy: h / 2, cz: 0, hx: w / 2, hy: h / 2, hz: d / 2 };
  return finish({ kind: 'crate', x, z, size, swapSize, look, dynamic: true, vy: 0, parts: [makePart(hp, box, true)] });
}

const isSlab = (part) => part.role === 'floor' || part.role === 'roof';

function storeyStands(dest, level) {
  const piers = dest.parts.filter((part) => part.piece === 'pier' && part.level === level && !part.crushed);
  return piers.filter((part) => !isFinal(dest, part)).length >= piers.length * SUPPORT_NEEDED;
}

// The walls of a house storey can no longer carry what is above them: the storey and its
// ceiling are crushed, and everything higher comes down one floor and takes fall damage
// (which can bring the next storey down too).
function collapseStorey(dest, level, yaw, out) {
  const fh = dest.floorHeight;
  const final = finalStage(dest.kind);
  const fallen = [];
  let big = 0;
  dest.parts.forEach((part, i) => {
    const ceiling = isSlab(part) && part.level === level + 1 && !part.crushed;
    const contents = !isSlab(part) && part.level === level && !part.crushed;
    if (ceiling || contents) {
      const b = part.box;
      // A flattened storey leaves a few loose blocks, not one per piece.
      if (part.stage !== final && b.hx * b.hy * b.hz * 8 >= BLOCK_VOLUME && big++ % 8 === 0) {
        out.blocks?.push({ x: dest.x + b.cx, y: dest.y + level * fh + 1, z: dest.z + b.cz, yaw });
      }
      part.crushed = true;
      part.level = level;
      part.hp = 0;
      part.solid = false;
      part.box = { ...b, cy: level * fh + REMNANT_HALF_HEIGHT, hy: REMNANT_HALF_HEIGHT };
      if (part.stage !== final) {
        part.stage = final;
        part.yaw = yaw;
        out.events.push({ type: 'stage', d: dest.id, p: i, stage: final });
      }
    } else if (part.level > level) {
      part.level -= 1;
      part.box.cy -= fh;
      out.dropped?.set(i, (out.dropped.get(i) ?? 0) + fh);
      fallen.push(i);
    } else {
      return;
    }
    out.changed.add(i);
  });
  dest.floors -= 1;
  out.collapses?.push(level);
  out.events.push({ type: 'collapse', d: dest.id, level, floors: dest.floors });
  for (const i of fallen) damagePart(dest, i, dest.parts[i].maxHp * FALL_DAMAGE_FRACTION, yaw, out);
}

const ON_FINAL = {
  house(dest, index, yaw, out) {
    const part = dest.parts[index];
    const b = part.box;
    if (b.hx * b.hy * b.hz * 8 >= BLOCK_VOLUME) out.blocks?.push({ x: dest.x + b.cx, y: dest.y + b.cy, z: dest.z + b.cz, yaw });
    part.solid = false;
    // What is left lies on the floor the piece stood on; a broken floor panel falls to the storey below.
    const floor = (isSlab(part) ? part.level - 1 : part.level) * dest.floorHeight;
    part.box = { ...b, cy: floor + REMNANT_HALF_HEIGHT, hy: REMNANT_HALF_HEIGHT };
    // A pier cannot hang in the air once the sill under it is gone.
    if (part.piece === 'sill') {
      dest.parts.forEach((other, i) => {
        if (other.bay === part.bay && other.piece === 'pier') damagePart(dest, i, other.hp, yaw, out);
      });
    }
    if (part.piece === 'pier' && !part.crushed && !storeyStands(dest, part.level)) collapseStorey(dest, part.level, yaw, out);
  },
  wall(dest, index) {
    const part = dest.parts[index];
    part.solid = false;
    part.box = { ...part.box, cy: 0.15, hy: 0.15 };
  },
  crate(dest, index) {
    const part = dest.parts[index];
    part.solid = false;
    part.box = { ...part.box, cy: 0.1, hy: 0.1 };
  },
  // The chunk turns into a rubble mound at the foot of its column, and everything stacked
  // above it drops one storey and takes fall damage (which can cascade).
  building(dest, index, yaw, out) {
    const part = dest.parts[index];
    const oldCy = part.box.cy;
    part.solid = false;
    part.box = { ...part.box, cy: RUBBLE_HALF_HEIGHT, hy: RUBBLE_HALF_HEIGHT };
    const above = [];
    dest.parts.forEach((other, i) => {
      if (other.col === part.col && !isFinal(dest, other) && other.box.cy > oldCy) above.push(i);
    });
    for (const i of above) {
      dest.parts[i].box.cy -= dest.chunk;
      out.changed.add(i);
    }
    for (const i of above) {
      damagePart(dest, i, dest.parts[i].maxHp * FALL_DAMAGE_FRACTION, yaw, out);
    }
    const columnStanding = dest.parts.some((other) => other.col === part.col && !isFinal(dest, other));
    if (!columnStanding) part.solid = true;
  },
  tree(dest, index) {
    const part = dest.parts[index];
    part.box = { ...part.box, cy: STUMP_HALF_HEIGHT, hy: STUMP_HALF_HEIGHT };
  },
};

// Applies damage to one part. `out` collects { changed: Set<partIndex>, events: [] }.
export function damagePart(dest, index, amount, yaw, out) {
  const part = dest.parts[index];
  if (dest.indestructible || part.indestructible || isFinal(dest, part) || !(amount > 0)) return;
  part.hp = Math.max(0, part.hp - amount);
  out.changed.add(index);
  const stage = stageFor(dest.kind, part.hp, part.maxHp);
  if (stage === part.stage) return;
  part.stage = stage;
  part.yaw = yaw;
  out.events.push({ type: 'stage', d: dest.id, p: index, stage });
  if (stage === finalStage(dest.kind)) ON_FINAL[dest.kind]?.(dest, index, yaw, out);
}
