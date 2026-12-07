// Architecture is shared by rendering, movement, projectiles and camera collision.
// Coordinates are local to a building; front=-1 turns its plan through 180 degrees.
export const CITY = { half: 28, roadWidth: 10, floorHeight: 3.6, stepHeight: 0.2 };

function part(role, cx, cy, cz, w, h, d, extra = {}) {
  return { role, box: { cx, cy, cz, hx: w / 2, hy: h / 2, hz: d / 2 },
    hp: 60, maxHp: 60, stage: 0, solid: true, yaw: 0, ...extra };
}

export function createCityBuilding({ x, z, floors = 2, tint = 0, label = 'CORNER HOUSE', front = 1 }) {
  const width = 12, depth = 12, t = 0.28, fh = CITY.floorHeight;
  const parts = [];
  const add = (role, cx, cy, cz, w, h, d, extra) => parts.push(part(role, cx, cy, cz, w, h, d, extra));
  const fixed = { indestructible: true };
  // Four bays per facade. Ground-level middle bays form a wide, flush entrance on
  // both sides. Upper bays have genuinely open windows, with sills and lintels.
  // The piers between openings carry the storey above; each stands on its bay's sill.
  let bays = 0;
  for (let level = 0; level < floors; level++) {
    const base = level * fh;
    for (const side of [-1, 1]) {
      for (let bay = 0; bay < 4; bay++) {
        const along = -4.5 + bay * 3;
        const doorway = level === 0 && (bay === 1 || bay === 2);
        if (doorway) {
          add('wall', along, base + 3.15, side * 6, 3, 0.9, t, { level });
        } else {
          const front = { level, bay: bays++ };
          add('wall', along, base + 0.55, side * 6, 3, 1.1, t, { ...front, piece: 'sill' });
          add('wall', along, base + 3.15, side * 6, 3, 0.9, t, { level });
          add('wall', along - 1.2, base + 1.9, side * 6, 0.6, 1.6, t, { ...front, piece: 'pier' });
          add('wall', along + 1.2, base + 1.9, side * 6, 0.6, 1.6, t, { ...front, piece: 'pier' });
        }
        const flank = { level, bay: bays++ };
        add('wall', side * 6, base + 0.55, along, t, 1.1, 3, { ...flank, piece: 'sill' });
        add('wall', side * 6, base + 3.15, along, t, 0.9, 3, { level });
        add('wall', side * 6, base + 1.9, along - 1.2, t, 1.6, 0.6, { ...flank, piece: 'pier' });
        add('wall', side * 6, base + 1.9, along + 1.2, t, 1.6, 0.6, { ...flank, piece: 'pier' });
      }
    }
  }
  add('floor', 0, -0.1, 0, 12, 0.2, 12, { ...fixed, level: 0 });
  // Stairwell x=[-5.3,-3.3], z=[-4,4]. Each floor has an actual opening.
  for (let level = 1; level <= floors; level++) {
    const y = level * fh - 0.1;
    const role = level === floors ? 'roof' : 'floor';
    // Upper floors and the roof are breakable panels, so damage opens a hole, not the whole slab.
    for (const cz of [-4.5, -1.5, 1.5, 4.5]) {
      add(role, -5.65, y, cz, 0.7, 0.2, 3, { level });
      for (const [cx, w] of [[-1.65, 3.3], [1.5, 3], [4.5, 3]]) add(role, cx, y, cz, w, 0.2, 3, { level });
    }
    add(role, -4.3, y, -5, 2, 0.2, 2, { level });
    add(role, -4.3, y, 5, 2, 0.2, 2, { level });
    // A flight is a series of thin treads, not solid columns filling the room below.
    for (let step = 0; step < 18; step++) {
      add('stair', -4.3, (level - 1) * fh + (step + 1) * CITY.stepHeight - 0.07,
        -4 + (step + 0.5) * (8 / 18), 2, 0.14, 8 / 18, { ...fixed, level: level - 1 });
    }
  }
  // Roof parapets, and usable furniture that also blocks movement/line of sight.
  for (const side of [-1, 1]) {
    add('parapet', 0, floors * fh + 0.45, side * 6, 12, 0.9, t, { ...fixed, level: floors });
    add('parapet', side * 6, floors * fh + 0.45, 0, t, 0.9, 12, { ...fixed, level: floors });
  }
  for (let level = 0; level < floors; level++) {
    for (const side of [-1, 1]) add('desk', 3.5, level * fh + 0.45, side * 3, 2.5, 0.9, 1.1, { ...fixed, level });
    if (level > 0) add('partition', 3.5, level * fh + 1.2, 0, 4.5, 2.4, 0.18, { level });
  }
  for (const p of parts) { p.box.cx *= front; p.box.cz *= front; }
  return { kind: 'house', x, y: 0, z, width, depth, floors, floorHeight: fh, front, tint, label,
    reach: Math.hypot(6.2, 6.2), parts };
}

export function createCityFixture({ x, z, type, front = 1 }) {
  const parts = type === 'lamp'
    ? [part('pole', 0, 2.6, 0, 0.18, 5.2, 0.18)]
    : [part('planter', 0, 0.4, 0, 1.8, 0.8, 1.8)];
  return { kind: 'fixture', x, y: 0, z, type, front, indestructible: true, reach: 1.4, parts };
}
