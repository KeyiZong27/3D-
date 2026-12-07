import * as THREE from 'three';
import { fractureChunk, clearFractureGeometry } from './fracture.js';

const CUBE = new THREE.BoxGeometry(1, 1, 1);
const LEAF = new THREE.IcosahedronGeometry(1, 1);
const PALETTES = [
  { wall: 0xd4c4aa, base: 0x786d60, trim: 0xf1e6d2, accent: 0x31545a },
  { wall: 0xb5c1b8, base: 0x546762, trim: 0xe8e4d6, accent: 0x9a543d },
];
const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.86, ...extra });

function cube(group, material, w, h, d, x, y, z) {
  const mesh = new THREE.Mesh(CUBE, material);
  mesh.scale.set(w, h, d);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function signTexture(text, subtitle, background = '#294b50') {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = background; ctx.fillRect(0, 0, 1024, 256);
  ctx.strokeStyle = '#c6b78c'; ctx.lineWidth = 4; ctx.strokeRect(14, 14, 996, 228);
  ctx.textAlign = 'center'; ctx.fillStyle = '#f3ecd9';
  ctx.font = 'bold 60px sans-serif'; ctx.fillText(text, 512, 120);
  ctx.font = '24px sans-serif'; ctx.fillText(subtitle, 512, 181);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class CityBuildingView {
  constructor(dest, fx) {
    this.dest = dest; this.fx = fx;
    this.group = new THREE.Group();
    this.group.position.set(dest.x, dest.y, dest.z);
    const p = PALETTES[dest.tint % PALETTES.length];
    this.palette = p;
    this.materials = {
      wall: mat(p.wall), cracked: mat(p.wall), base: mat(p.base), trim: mat(p.trim),
      floor: mat(0xa29a8b), roof: mat(0x696e6b), stair: mat(0xc0b9aa),
      parapet: mat(p.wall), desk: mat(0x795a40), partition: mat(0xded7c5),
      metal: mat(0x28383c), accent: mat(p.accent), inside: mat(0x736f65),
      light: mat(0xffe6b0, { emissive: 0xffdca0, emissiveIntensity: 0.6 }),
    };
    this.materials.cracked.color.multiplyScalar(0.7);
    this.parts = dest.parts.map(() => { const group = new THREE.Group(); this.group.add(group); return { group, stage: -1, fall: 0 }; });
    dest.parts.forEach((_, i) => this.sync(i, true));
    this.addDetails();
  }

  // `quiet` skips the per-piece effects: a flattened storey changes dozens of pieces at once.
  sync(index, instant, quiet = false) {
    const part = this.dest.parts[index], view = this.parts[index];
    const b = part.box;
    // The height is eased in update(), so a storey that came down is seen to fall.
    view.targetY = b.cy;
    if (view.stage === part.stage) {
      if (instant) view.group.position.y = b.cy;
      return;
    }
    const previousY = view.group.position.y;
    const settled = instant || view.stage === -1 || part.stage === 2;
    clearFractureGeometry(view.group);
    view.stage = part.stage;
    view.group.position.set(b.cx, settled ? b.cy : previousY, b.cz);
    const m = this.materials;
    if (part.stage === 2) {
      // What is left of a piece lies on the floor it stood on, never fills the room with a cube.
      for (let n = 0; n < 5; n++) cube(view.group, m.inside,
        Math.max(0.08, b.hx * 0.3), 0.12, Math.max(0.08, b.hz * 0.3),
        (n / 4 - 0.5) * b.hx * 1.5, 0, (n % 2 - 0.5) * b.hz);
      if (!instant && !quiet) {
        const fragments = fractureChunk(1, this.dest.id * 1000 + index, m.wall, m.inside);
        if (fragments) {
          // Use the actual thin-wall dimensions when emitting fractured geometry.
          this.fx.wallFragments(fragments, this.dest.x + b.cx, this.dest.y + previousY,
            this.dest.z + b.cz, b.hx * 2, view.height ?? 0.2, b.hz * 2, part.yaw);
        } else this.fx.debris(this.dest.x + b.cx, previousY, this.dest.z + b.cz, this.palette.wall, 8);
      }
    } else {
      view.height = b.hy * 2;
      let material = m[part.role] ?? m.wall;
      if (part.role === 'wall' && part.level === 0) material = m.base;
      if (part.stage === 1) material = m.cracked;
      if (part.role === 'desk') {
        cube(view.group, material, b.hx * 2, 0.12, b.hz * 2, 0, b.hy - 0.06, 0);
        for (const x of [-1, 1]) for (const z of [-1, 1])
          cube(view.group, m.metal, 0.09, b.hy * 2 - 0.12, 0.09, x * (b.hx - 0.15), -0.06, z * (b.hz - 0.15));
      } else cube(view.group, material, b.hx * 2, b.hy * 2, b.hz * 2, 0, 0, 0);
      // Recessed masonry bands and window sills are attached to their wall segment.
      if (part.role === 'wall' && b.hy === 0.55) {
        cube(view.group, m.trim, b.hx * 2 + 0.06, 0.09, b.hz * 2 + 0.06, 0, b.hy, 0);
      }
      if (part.role === 'stair') cube(view.group, m.metal, b.hx * 2, 0.015, 0.045, 0, b.hy + 0.008, -this.dest.front * (b.hz - 0.025));
    }
    if (!instant && !quiet) this.fx.puff(this.dest.x + b.cx, previousY, this.dest.z + b.cz, 0xb7aa91, 4, { size: 0.6, spread: 1 });
  }

  // The decoration is laid out per storey, so it is rebuilt for the storeys that are left.
  collapse(floors) {
    this.dest.floors = floors;
    this.group.remove(this.details);
    this.details.traverse((o) => {
      if (o.geometry && o.geometry !== CUBE) o.geometry.dispose();
      if (o.material?.map) { o.material.map.dispose(); o.material.dispose(); }
    });
    this.addDetails();
  }

  addDetails() {
    const d = this.dest, m = this.materials, f = d.front;
    const group = new THREE.Group();
    this.details = group;
    this.group.add(group);
    if (d.floors > 0) {
      const texture = signTexture(d.label, 'RIVERSIDE DISTRICT  ·  EST. 1986', d.tint ? '#80503c' : '#294b50');
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.8, 1.15), new THREE.MeshStandardMaterial({ map: texture, roughness: 0.8 }));
      sign.position.set(0, 3.25, f * 6.16);
      sign.rotation.y = f === 1 ? 0 : Math.PI;
      group.add(sign);
      // Canopy sits above the entrance, leaving 2.65m clear headroom.
      cube(group, m.accent, 6.3, 0.12, 1.15, 0, 2.72, f * 6.35);
    }
    for (let level = 1; level <= d.floors; level++) {
      const y = level * d.floorHeight;
      for (const side of [-1, 1]) {
        cube(group, m.trim, 12.5, 0.16, 0.38, 0, y, side * 6);
        cube(group, m.trim, 0.38, 0.16, 12.5, side * 6, y, 0);
      }
    }
    // Interior details remain off the entrance and the stair approach routes.
    for (let level = 0; level < d.floors; level++) {
      const y = level * d.floorHeight;
      for (const side of [-1, 1]) {
        cube(group, m.accent, 3.7, 0.012, 2.4, 2.5 * f, y + 0.012, side * 3);
        cube(group, m.light, 1.8, 0.04, 0.45, 0, y + d.floorHeight - 0.24, side * 2.8);
        // Desktop books and a monitor make the upper floors read as occupied spaces.
        cube(group, m.accent, 0.45, 0.12, 0.34, 3.2 * f, y + 0.97, side * 3);
        if (level > 0) cube(group, m.metal, 0.65, 0.4, 0.07, 3.9 * f, y + 1.14, side * 3);
      }
      const floorSign = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.35), new THREE.MeshBasicMaterial({
        map: signTexture(`0${level + 1}  /  UP`, 'STAIRS'), side: THREE.DoubleSide,
      }));
      floorSign.position.set(-4.3 * f, y + 2.4, -5.8 * f);
      floorSign.rotation.y = f === 1 ? 0 : Math.PI;
      group.add(floorSign);
    }
  }

  update(dt) {
    for (const view of this.parts) {
      const y = view.group.position.y;
      if (y <= view.targetY) {
        view.fall = 0;
        continue;
      }
      view.fall += 30 * dt;
      view.group.position.y = Math.max(view.targetY, y - view.fall * dt);
    }
  }

  dispose() {
    const geometry = new Set(), material = new Set(Object.values(this.materials)), textures = new Set();
    this.group.traverse((o) => {
      if (o.geometry && o.geometry !== CUBE) geometry.add(o.geometry);
      if (o.material) for (const m of [o.material].flat()) material.add(m);
    });
    for (const m of material) { if (m.map) textures.add(m.map); m.dispose(); }
    for (const t of textures) t.dispose();
    for (const g of geometry) g.dispose();
  }
}

export class CityFixtureView {
  constructor(dest) {
    this.group = new THREE.Group();
    this.group.position.set(dest.x, 0, dest.z);
    this.materials = [mat(0x374448), mat(0xd8d0bd), mat(0x4d654c), mat(0xffe7a8, { emissive: 0xffdc8c, emissiveIntensity: 0.7 })];
    const [metal, stone, leaf, light] = this.materials;
    if (dest.type === 'lamp') {
      cube(this.group, metal, 0.18, 5.2, 0.18, 0, 2.6, 0);
      cube(this.group, metal, 1.3, 0.12, 0.12, 0.55, 5.15, 0);
      cube(this.group, metal, 0.8, 0.16, 0.45, 1, 5.1, 0);
      cube(this.group, light, 0.65, 0.035, 0.35, 1, 5, 0);
    } else {
      cube(this.group, stone, 1.8, 0.8, 1.8, 0, 0.4, 0);
      cube(this.group, metal, 1.6, 0.04, 1.6, 0, 0.81, 0);
      for (const x of [-0.45, 0.45]) for (const z of [-0.45, 0.45]) {
        const bush = new THREE.Mesh(LEAF, leaf); bush.scale.set(0.55, 0.6, 0.55);
        bush.position.set(x, 1.1, z); bush.castShadow = true; this.group.add(bush);
      }
    }
  }
  sync() {}
  update() {}
  dispose() { for (const m of this.materials) m.dispose(); }
}

export function addCityStreets(world, half) {
  const materials = [mat(0x343b40), mat(0xb8b2a3), mat(0xe5ddbd), mat(0x778079), mat(0xb39c68), mat(0x7c898c), mat(0x354e5b)];
  const [asphalt, pavement, paint, curb, yellow, distant, glass] = materials;
  const group = new THREE.Group(); world.add(group);
  // All walking surfaces are flush; raised kerbs would need separate colliders.
  cube(group, asphalt, half * 2, 0.012, 10, 0, 0, 0);
  cube(group, asphalt, 10, 0.013, half * 2, 0, 0, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    cube(group, pavement, 22.7, 0.015, 22.7, sx * 16.65, 0, sz * 16.65);
    cube(group, curb, 0.18, 0.02, 22.7, sx * 5.35, 0, sz * 16.65);
    cube(group, curb, 22.7, 0.02, 0.18, sx * 16.65, 0, sz * 5.35);
    // Sidewalk joints give the street a human scale.
    for (let n = 7; n < half; n += 2) {
      cube(group, curb, 0.025, 0.017, 22, sx * n, 0, sz * 16.5);
      cube(group, curb, 22, 0.017, 0.025, sx * 16.5, 0, sz * n);
    }
  }
  for (const side of [-1, 1]) {
    for (let n = 11; n < half; n += 4) {
      cube(group, yellow, 2, 0.016, 0.08, side * n, 0.008, -0.16);
      cube(group, yellow, 2, 0.016, 0.08, side * n, 0.008, 0.16);
      cube(group, yellow, 0.08, 0.017, 2, -0.16, 0.008, side * n);
      cube(group, yellow, 0.08, 0.017, 2, 0.16, 0.008, side * n);
    }
    for (let n = -4; n <= 4; n++) {
      cube(group, paint, 0.55, 0.018, 2, n, 0.009, side * 7);
      cube(group, paint, 2, 0.018, 0.55, side * 7, 0.009, n);
    }
    cube(group, paint, 8.8, 0.018, 0.12, 0, 0.009, side * 8.5);
    cube(group, paint, 0.12, 0.018, 8.8, side * 8.5, 0.009, 0);
    // Background facades beyond the playable district give the streets a skyline.
    for (const along of [-22, 0, 22]) {
      const height = along === 0 ? 22 : 15;
      cube(group, distant, 14, height, 10, along, height / 2, side * 39);
      cube(group, distant, 10, height - 3, 14, side * 39, (height - 3) / 2, along);
      for (let level = 2; level < height - 1; level += 3) {
        for (let bay = -5; bay <= 5; bay += 2.5)
          cube(group, glass, 1.2, 1.6, 0.04, along + bay, level, side * 33.98);
      }
      for (let level = 2; level < height - 4; level += 3) {
        for (let bay = -5; bay <= 5; bay += 2.5)
          cube(group, glass, 0.04, 1.6, 1.2, side * 33.98, level, along + bay);
      }
    }
    // A visible edge between the playable block and background-only architecture.
    for (let n = -26; n <= 26; n += 2) {
      cube(group, curb, 0.12, 0.9, 0.12, n, 0.45, side * 28.5);
      cube(group, curb, 0.12, 0.9, 0.12, side * 28.5, 0.45, n);
    }
    cube(group, curb, 56, 0.08, 0.08, 0, 0.9, side * 28.5);
    cube(group, curb, 0.08, 0.08, 56, side * 28.5, 0.9, 0);
  }
  return () => { world.remove(group); for (const m of materials) m.dispose(); };
}
