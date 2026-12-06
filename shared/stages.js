import { createBuilding, createTree, createGrass, createWall, createCrate } from './destructibles.js';
import { CONFIG } from './config.js';
import { createCityBuilding, createCityFixture } from './city.js';

// Slots 0..n/2-1 are team 0, the rest team 1. Layouts are point-symmetric, so are the spawns.
function spawns(x, spread) {
  const west = (z) => ({ x: -x, z, yaw: Math.PI / 2 });
  const east = (z) => ({ x, z: -z, yaw: -Math.PI / 2 });
  return { 2: [west(0), east(0)], 4: [west(-spread), west(spread), east(-spread), east(spread)] };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Every layout is point-symmetric about the origin so neither spawn has a terrain advantage.
function mirrored(items, factory) {
  const out = [];
  for (const item of items) {
    out.push(factory(item));
    out.push(factory({ ...item, x: -item.x, z: -item.z }));
  }
  return out;
}

function withIds(list) {
  list.forEach((d, i) => { d.id = i; });
  return list;
}

function buildCity() {
  const buildings = [];
  for (const spec of [
    { x: -15, z: -15, floors: 3, tint: 0, label: 'ATELIER / 工作室' },
    { x: 15, z: -15, floors: 2, tint: 1, label: 'CORNER / 街角咖啡' },
  ]) {
    buildings.push(createCityBuilding({ ...spec, front: 1 }));
    buildings.push(createCityBuilding({ ...spec, x: -spec.x, z: -spec.z, front: -1 }));
  }
  const fixtures = mirrored([
    { x: -6.5, z: -12, type: 'lamp' }, { x: -6.5, z: 22, type: 'lamp' },
    { x: 12, z: -6.5, type: 'lamp' }, { x: -22, z: -6.5, type: 'lamp' },
    { x: -24, z: -15, type: 'planter' }, { x: -18, z: -24, type: 'planter' },
    { x: 24, z: -15, type: 'planter' }, { x: 18, z: -24, type: 'planter' },
  ], createCityFixture);
  // Swap targets on the street corners, clear of the doorways.
  const crates = mirrored([
    { x: -7.2, z: -7.2, size: [1, 1, 1], hp: CONFIG.crateHp, swapSize: 2 },
    { x: 7.2, z: -7.2, size: [1, 1, 1], hp: CONFIG.crateHp, swapSize: 2 },
  ], createCrate);
  return withIds([...buildings, ...fixtures, ...crates]);
}

function buildWild() {
  const rand = mulberry32(20261206);
  const trees = [];
  let guard = 0;
  while (trees.length < 9 && guard++ < 500) {
    const x = -2 - rand() * 22;
    const z = (rand() * 2 - 1) * 22;
    if (Math.hypot(x + 5, z) < 4) continue;
    const clear = trees.every((t) => Math.hypot(t.x - x, t.z - z) > 3 && Math.hypot(t.x + x, t.z + z) > 3);
    if (clear) trees.push({ x, z, height: 3.6 + rand() * 1.2, variant: Math.floor(rand() * 1000) });
  }
  const grass = [];
  guard = 0;
  while (grass.length < 30 && guard++ < 500) {
    const x = -rand() * 24;
    const z = (rand() * 2 - 1) * 24;
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 1.2)) continue;
    grass.push({ x, z, variant: Math.floor(rand() * 1000) });
  }
  return withIds([...mirrored(trees, createTree), ...mirrored(grass, createGrass)]);
}

// Small walled yard. A high divider with a breakable centre splits it in two; the ways round
// are the narrow lanes at either tip of the divider and the wider runs along the outer walls.
function buildCourtyard() {
  const half = 16;
  const high = { height: 4, indestructible: true };
  const perimeter = [
    createWall({ x: 0, z: half + 0.3, axis: 'x', length: half * 2 + 1.2, thickness: 0.6, ...high }),
    createWall({ x: 0, z: -half - 0.3, axis: 'x', length: half * 2 + 1.2, thickness: 0.6, ...high }),
    createWall({ x: half + 0.3, z: 0, axis: 'z', length: half * 2, thickness: 0.6, ...high }),
    createWall({ x: -half - 0.3, z: 0, axis: 'z', length: half * 2, thickness: 0.6, ...high }),
  ];
  const centre = createWall({ x: 0, z: 0, axis: 'z', length: 4, height: 4, thickness: 0.6, hp: CONFIG.wallSegmentHp });
  const walls = mirrored([
    { x: 0, z: 4.5, axis: 'z', length: 5, thickness: 0.6, ...high },
    { x: 0, z: 10, axis: 'x', length: 10, ...high },
    // Low wall: blocks a standing fighter's sight, a jump sees over it.
    { x: -7, z: -1.5, axis: 'z', length: 3, height: 1.8, indestructible: true },
    { x: -7.5, z: 4, axis: 'x', length: 3, height: 3, hp: CONFIG.wallSegmentHp },
    // Two stubs leaving a gap only the small crate fits in.
    { x: -12.4, z: 9, axis: 'x', length: 2.2, ...high },
    { x: -9.6, z: 9, axis: 'x', length: 2.2, ...high },
  ], createWall);
  const crates = mirrored([
    { x: -9, z: -5, size: [1, 1, 1], hp: CONFIG.crateHp, swapSize: 2 },
    { x: -3, z: -1.5, size: [1, 1, 1], hp: CONFIG.crateHp, swapSize: 2 },
    { x: -11, z: 9, size: [0.6, 0.6, 0.6], hp: CONFIG.crateHp, swapSize: 1 },
  ], createCrate);
  return withIds([...perimeter, centre, ...walls, ...crates]);
}

export const STAGES = {
  courtyard: { id: 'courtyard', name: '庭院', half: 16, spawns: spawns(12, 2), build: buildCourtyard },
  city: { id: 'city', name: '城市', half: 28, spawns: spawns(5, 2), build: buildCity },
  wild: { id: 'wild', name: '野外', half: 28, spawns: spawns(5, 2), build: buildWild },
};

export const DEFAULT_STAGE = 'city';
export const STAGE_LIST = Object.values(STAGES).map(({ id, name }) => ({ id, name }));
