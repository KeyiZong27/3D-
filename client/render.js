import * as THREE from 'three';
import { CONFIG, magnetPower } from '/shared/config.js';
import { TEAM_COLORS, BODY } from '/shared/characters.js';
import { finalStage } from '/shared/destructibles.js';
import { CAMERA, cameraRay, magnetSpot } from '/shared/aim.js';
import { raycast } from '/shared/world.js';
import { FighterView } from './fighter.js';
import { play } from './sound.js';
import { fractureChunk, clearFractureGeometry } from './fracture.js';
import { CityBuildingView, CityFixtureView, addCityStreets } from './city.js';

const STAGE_LOOK = {
  courtyard: { sky: 0xb7c6d6, ground: 0x7d786c },
  city: { sky: 0xa9bbd0, ground: 0x55585e },
  wild: { sky: 0x8fc4ea, ground: 0x55803c },
};
const FACADE_TINTS = ['#b9a58c', '#8fa3b5', '#a9b0a0', '#b08f8f'];
const MAX_SETTLED_DEBRIS = 300;

const BOX = new THREE.BoxGeometry(1, 1, 1);
const BALL = new THREE.SphereGeometry(1, 10, 8);
const ROCK = new THREE.DodecahedronGeometry(1, 0);

function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function box(material, sx, sy, sz, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(BOX, material);
  mesh.scale.set(sx, sy, sz);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function standard(color, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
}

// Transient particles (dust, sparks) plus debris that flies off and then stays where it lands.
class Effects {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.flying = [];
    this.settled = [];
    this.puffs = [];
    this.fractureQueue = [];
    this.materials = new Map();
  }

  material(color) {
    const key = new THREE.Color(color).getHex();
    if (!this.materials.has(key)) this.materials.set(key, standard(key));
    return this.materials.get(key);
  }

  fracture(x, y, z, size, seed, color, yaw) {
    // Bound simultaneous cascades; geometry generation is spread across frames.
    if (this.fractureQueue.length < 24) this.fractureQueue.push({ x, y, z, size, seed, color: color.clone(), yaw });
  }

  spawnFracture(job) {
    const { x, y, z, size, seed, color, yaw } = job;
    const fragments = fractureChunk(size, seed, this.material(color), this.material(color.clone().multiplyScalar(0.65)));
    if (!fragments) {
      this.debris(x, y, z, color, 12, { spread: size, speed: 6, size: 0.3 });
      return;
    }
    const rand = rng(seed);
    for (const mesh of fragments) {
      mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox;
      mesh.position.add(new THREE.Vector3(x, y, z));
      this.group.add(mesh);
      this.flying.push({
        mesh, vx: Math.sin(yaw) * 3 + (rand() - 0.5) * 5,
        vz: Math.cos(yaw) * 3 + (rand() - 0.5) * 5,
        vy: 2 + rand() * 4, rest: -bounds.min.y,
        bounces: 0, fractured: true,
      });
    }
  }

  removeDebris(mesh) {
    this.group.remove(mesh);
    if (mesh.userData.ownedGeometry) mesh.geometry.dispose();
  }

  wallFragments(fragments, x, y, z, w, h, depth, yaw) {
    for (const mesh of fragments) {
      mesh.position.multiply(new THREE.Vector3(w, h, depth)).add(new THREE.Vector3(x, y, z));
      mesh.geometry.scale(w, h, depth);
      mesh.geometry.computeBoundingBox();
      this.group.add(mesh);
      this.flying.push({ mesh, vx: Math.sin(yaw) * 3 + (Math.random() - 0.5) * 2,
        vz: Math.cos(yaw) * 3 + (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 2,
        rest: -mesh.geometry.boundingBox.min.y, bounces: 0, fractured: true });
    }
  }

  debris(x, y, z, color, count, { spread = 1, speed = 4, size = 0.22 } = {}) {
    const material = this.material(color);
    for (let i = 0; i < count; i++) {
      const s = size * (0.5 + Math.random());
      const mesh = box(material, s, s * (0.4 + Math.random() * 0.6), s);
      mesh.position.set(x + (Math.random() - 0.5) * spread, y + (Math.random() - 0.5) * spread, z + (Math.random() - 0.5) * spread);
      mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      this.group.add(mesh);
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.3 + Math.random() * 0.7);
      this.flying.push({ mesh, vx: Math.cos(a) * v, vy: speed * (0.2 + Math.random() * 0.8), vz: Math.sin(a) * v, rest: s * 0.3 });
    }
  }

  puff(x, y, z, color, count, { size = 0.5, rise = 1.2, life = 0.9, spread = 1 } = {}) {
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(BALL, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false }));
      mesh.position.set(x + (Math.random() - 0.5) * spread, y + (Math.random() - 0.5) * spread * 0.5, z + (Math.random() - 0.5) * spread);
      this.group.add(mesh);
      const s = size * (0.6 + Math.random() * 0.8);
      this.puffs.push({ mesh, age: 0, life: life * (0.6 + Math.random() * 0.6), from: s * 0.4, to: s * 2, rise, opacity: 0.5 });
    }
  }

  // Shock sphere that grows to the real blast radius, so the reach of an explosion is readable.
  blast(x, y, z, radius, color) {
    const mesh = new THREE.Mesh(BALL, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, depthWrite: false }));
    mesh.position.set(x, y, z);
    this.group.add(mesh);
    this.puffs.push({ mesh, age: 0, life: 0.45, from: 0.3, to: radius, rise: 0, opacity: 0.6 });
  }

  // Vertical flash marking each end of a swap.
  column(x, y, z) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.2, 12, 1, true), new THREE.MeshBasicMaterial({ color: 0xffe14a, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
    mesh.position.set(x, y + 1.1, z);
    this.group.add(mesh);
    this.puffs.push({ mesh, age: 0, life: 0.4, from: 1, to: 1.6, rise: 0, opacity: 0.7, keepY: true });
  }

  update(dt) {
    if (this.fractureQueue.length) this.spawnFracture(this.fractureQueue.shift());
    // Avoid a large physics jump after switching browser tabs.
    dt = Math.min(dt, 1 / 30);
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const d = this.flying[i];
      d.vy -= 20 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y += d.vy * dt;
      d.mesh.position.z += d.vz * dt;
      if (!d.fractured) {
        d.mesh.rotation.x += 6 * dt;
        d.mesh.rotation.z += 4 * dt;
      } else {
        // Y rotation preserves the geometry's exact ground clearance.
        d.mesh.rotation.y += d.vx * dt;
      }
      if (d.mesh.position.y > d.rest) continue;
      d.mesh.position.y = d.rest;
      if (d.fractured && d.bounces < 2 && Math.abs(d.vy) > 1.5) {
        d.vy = -d.vy * 0.28;
        d.vx *= 0.55;
        d.vz *= 0.55;
        d.bounces++;
        continue;
      }
      d.mesh.rotation.x = 0;
      d.mesh.rotation.z = 0;
      this.flying.splice(i, 1);
      this.settled.push(d.mesh);
      if (this.settled.length > MAX_SETTLED_DEBRIS) this.removeDebris(this.settled.shift());
    }
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) {
        this.group.remove(p.mesh);
        p.mesh.material.dispose();
        this.puffs.splice(i, 1);
        continue;
      }
      const s = p.from + (p.to - p.from) * k;
      if (p.keepY) p.mesh.scale.set(s, 1, s);
      else p.mesh.scale.setScalar(s);
      p.mesh.position.y += p.rise * dt;
      p.mesh.material.opacity = p.opacity * (1 - k);
    }
  }

  clear() {
    for (const p of this.puffs) p.mesh.material.dispose();
    for (const d of this.flying) this.removeDebris(d.mesh);
    for (const mesh of this.settled) this.removeDebris(mesh);
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
    this.fractureQueue = [];
    this.group.clear();
    this.flying = [];
    this.settled = [];
    this.puffs = [];
  }
}

const facadeCache = new Map();
function facadeTexture(tint, cracked) {
  const key = `${tint}:${cracked}`;
  if (facadeCache.has(key)) return facadeCache.get(key);
  const rand = rng(tint * 7 + (cracked ? 91 : 3));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = FACADE_TINTS[tint % FACADE_TINTS.length];
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(0, 118, 128, 10);
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 2; row++) {
      const smashed = cracked && rand() < 0.5;
      ctx.fillStyle = smashed ? '#0e0f12' : rand() < 0.3 ? '#e6d79a' : '#31455e';
      ctx.fillRect(14 + col * 38, 14 + row * 54, 24, 36);
    }
  }
  if (cracked) {
    ctx.strokeStyle = '#1b1917';
    ctx.lineWidth = 2;
    for (let n = 0; n < 5; n++) {
      let x = rand() * 128;
      let y = rand() * 128;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < 6; s++) {
        x += (rand() - 0.5) * 40;
        y += (rand() - 0.2) * 30;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  facadeCache.set(key, texture);
  return texture;
}

class BuildingView {
  constructor(dest, fx) {
    this.dest = dest;
    this.fx = fx;
    this.final = finalStage('building');
    this.group = new THREE.Group();
    this.group.position.set(dest.x, 0, dest.z);
    const c = dest.chunk;
    const tint = FACADE_TINTS[dest.tint % FACADE_TINTS.length];
    this.concrete = standard(new THREE.Color(tint).multiplyScalar(0.55));
    this.dark = standard(0x2a2a2e);
    this.rubbleTint = standard(tint);
    const roof = standard(new THREE.Color(tint).multiplyScalar(0.7));
    this.walls = [false, true].map((cracked) => {
      const side = standard(0xffffff, { map: facadeTexture(dest.tint, cracked) });
      return [side, side, roof, roof, side, side];
    });
    this.group.add(box(this.dark, dest.cols[0] * c + 0.6, 0.12, dest.cols[1] * c + 0.6, 0, 0.06, 0));
    this.chunks = dest.parts.map(() => {
      const group = new THREE.Group();
      this.group.add(group);
      return { group, stage: -1 };
    });
    dest.parts.forEach((_, i) => this.sync(i, true));
  }

  sync(i, instant) {
    const part = this.dest.parts[i];
    const view = this.chunks[i];
    const b = part.box;
    const c = this.dest.chunk;
    view.targetY = part.stage === this.final ? 0 : b.cy;
    if (view.stage !== part.stage) {
      const fromY = view.group.position.y;
      view.stage = part.stage;
      clearFractureGeometry(view.group);
      if (part.stage <= 1) {
        const mesh = new THREE.Mesh(BOX, this.walls[part.stage]);
        mesh.scale.setScalar(c);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        view.group.add(mesh);
      } else if (part.stage === 2) {
        if (!this.buildFractured(view.group, c, i)) this.buildBreached(view.group, c, i);
      } else {
        this.buildRubble(view.group, c, i);
        view.group.position.y = 0;
      }
      if (!instant) {
        const wx = this.dest.x + b.cx;
        const wz = this.dest.z + b.cz;
        const collapsed = part.stage === this.final;
        if (collapsed) this.fx.fracture(wx, fromY, wz, c, this.dest.id * 977 + i + 1, this.rubbleTint.color, part.yaw);
        else this.fx.debris(wx, fromY, wz, this.concrete.color, 5, { spread: c, speed: 3.5, size: 0.3 });
        this.fx.puff(wx, collapsed ? 0.8 : fromY, wz, 0xb8b2a6, collapsed ? 10 : 3, { size: collapsed ? 1.4 : 0.7, spread: c });
      }
    }
    view.group.position.x = b.cx;
    view.group.position.z = b.cz;
    if (instant) view.group.position.y = view.targetY;
  }

  buildFractured(group, c, index) {
    const fragments = fractureChunk(c, this.dest.id * 977 + index + 1, this.walls[1][0], this.concrete);
    if (!fragments) return false;
    const yaw = this.dest.parts[index].yaw;
    for (const mesh of fragments) {
      // Open the upper part of the struck face; retain the low fragments as a base.
      const facing = mesh.position.x * -Math.sin(yaw) + mesh.position.z * -Math.cos(yaw);
      if (facing > 0 && mesh.position.y > -c * 0.2) {
        mesh.geometry.dispose();
        continue;
      }
      mesh.scale.setScalar(0.985);
      group.add(mesh);
    }
    return true;
  }

  // A gutted storey: floor slab, corner columns and ragged wall remnants you can see through.
  buildBreached(group, c, seed) {
    const rand = rng(seed + this.dest.id * 131 + 1);
    const h = c / 2;
    group.add(box(this.concrete, c, 0.2, c, 0, -h + 0.1, 0));
    group.add(box(this.concrete, c * 0.55, 0.2, c, (rand() - 0.5) * c * 0.4, h - 0.1, 0));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) group.add(box(this.concrete, 0.4, c, 0.4, sx * (h - 0.2), 0, sz * (h - 0.2)));
    const seg = c / 3;
    for (let side = 0; side < 4; side++) {
      for (let k = 0; k < 3; k++) {
        if (rand() < 0.25) continue;
        const height = c * (0.2 + rand() * 0.6);
        const offset = (k - 1) * seg;
        const y = -h + height / 2;
        const material = rand() < 0.5 ? this.rubbleTint : this.concrete;
        if (side < 2) group.add(box(material, seg * 0.95, height, 0.2, offset, y, (side ? 1 : -1) * (h - 0.1)));
        else group.add(box(material, 0.2, height, seg * 0.95, (side === 2 ? 1 : -1) * (h - 0.1), y, offset));
      }
    }
  }

  buildRubble(group, c, seed) {
    const rand = rng(seed + this.dest.id * 977 + 5);
    const fragments = fractureChunk(c, this.dest.id * 977 + seed + 1, this.rubbleTint, this.concrete);
    if (fragments) {
      for (const mesh of fragments) {
        mesh.scale.set(0.65, 0.23, 0.65);
        mesh.geometry.computeBoundingBox();
        mesh.position.y = -mesh.geometry.boundingBox.min.y * 0.23;
        mesh.rotation.y = rand() * Math.PI;
        group.add(mesh);
      }
      return;
    }
    for (let n = 0; n < 9; n++) {
      const s = 0.25 + rand() * 0.45;
      const mesh = new THREE.Mesh(ROCK, rand() < 0.3 ? this.rubbleTint : this.concrete);
      mesh.scale.set(s * (1 + rand()), s * (0.5 + rand() * 0.5), s * (1 + rand()));
      mesh.position.set((rand() - 0.5) * c * 0.85, s * 0.4 + rand() * 0.25, (rand() - 0.5) * c * 0.85);
      mesh.rotation.y = rand() * Math.PI;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    for (let n = 0; n < 3; n++) {
      const bar = box(this.dark, 0.05, 1 + rand(), 0.05, (rand() - 0.5) * c * 0.7, 0.4, (rand() - 0.5) * c * 0.7);
      bar.rotation.set((rand() - 0.5) * 1.4, 0, (rand() - 0.5) * 1.4);
      group.add(bar);
    }
  }

  update(dt) {
    for (let i = 0; i < this.chunks.length; i++) {
      const view = this.chunks[i];
      const y = view.group.position.y;
      if (y <= view.targetY) continue;
      view.group.position.y = Math.max(view.targetY, y - 14 * dt);
      if (view.group.position.y === view.targetY) {
        const b = this.dest.parts[i].box;
        this.fx.puff(this.dest.x + b.cx, 0.5, this.dest.z + b.cz, 0xb8b2a6, 6, { size: 1.1, spread: this.dest.chunk });
      }
    }
  }
}

class TreeView {
  constructor(dest, fx) {
    this.dest = dest;
    this.fx = fx;
    this.final = finalStage('tree');
    this.group = new THREE.Group();
    this.group.position.set(dest.x, 0, dest.z);
    this.bark = standard(0x6b4a2f);
    this.wood = standard(0xcfa873);
    this.leaf = standard(new THREE.Color().setHSL(0.28 + (dest.variant % 10) * 0.006, 0.5, 0.3));

    const stump = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 0.6, 9), this.bark);
    stump.position.y = 0.3;
    stump.castShadow = true;
    this.group.add(stump);

    // heading picks the fall direction, tilt leans the trunk over around its base.
    this.heading = new THREE.Group();
    this.heading.position.y = 0.6;
    this.tilt = new THREE.Group();
    this.heading.add(this.tilt);
    this.group.add(this.heading);
    this.stage = -1;
    this.targetTilt = 0;
    this.speed = 0;
    this.sync(0, true);
  }

  sync(_, instant) {
    const part = this.dest.parts[0];
    if (part.stage === this.stage) return;
    this.stage = part.stage;
    const length = this.dest.height - 0.6;
    const rand = rng(this.dest.variant + 17);
    this.tilt.clear();

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.28, length, 9), this.bark);
    trunk.position.y = length / 2;
    trunk.castShadow = true;
    this.tilt.add(trunk);
    const blobs = [3, 2, 1, 1][part.stage];
    for (let n = 0; n < blobs; n++) {
      const r = 1.1 + rand() * 0.5;
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 0), this.leaf);
      blob.position.set((rand() - 0.5) * 1.4, length + 0.3 + rand() * 0.8, (rand() - 0.5) * 1.4);
      blob.castShadow = true;
      this.tilt.add(blob);
    }
    if (part.stage >= 1) this.tilt.add(box(this.wood, 0.3, 0.5, 0.16, 0, 0.5, -0.2));
    if (part.stage === this.final) {
      const cut = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.04, 9), this.wood);
      cut.position.y = 0.61;
      this.group.add(cut);
    }

    this.heading.rotation.y = part.yaw;
    this.targetTilt = [0, 0, 0.16, Math.PI / 2 + Math.asin(0.6 / length)][part.stage];
    if (instant) {
      this.tilt.rotation.x = this.targetTilt;
    } else {
      this.fx.debris(this.dest.x, this.dest.height, this.dest.z, this.leaf.color, 8, { spread: 2, speed: 2.5, size: 0.16 });
      this.fx.debris(this.dest.x, 1, this.dest.z, this.wood.color, 3, { spread: 0.4, speed: 3, size: 0.12 });
    }
  }

  update(dt) {
    const angle = this.tilt.rotation.x;
    if (angle >= this.targetTilt) {
      this.speed = 0;
      return;
    }
    this.speed += 3.5 * dt;
    this.tilt.rotation.x = Math.min(this.targetTilt, angle + this.speed * dt);
    if (this.tilt.rotation.x === this.targetTilt && this.stage === this.final) {
      const reach = this.dest.height * 0.8;
      const yaw = this.dest.parts[0].yaw;
      this.fx.puff(this.dest.x + Math.sin(yaw) * reach, 0.4, this.dest.z + Math.cos(yaw) * reach, 0x9c8f6e, 6, { size: 0.9, spread: 2 });
    }
  }
}

const BLADE = new THREE.ConeGeometry(0.07, 0.75, 4);
class GrassView {
  constructor(dest, fx) {
    this.dest = dest;
    this.fx = fx;
    this.group = new THREE.Group();
    this.group.position.set(dest.x, 0, dest.z);
    const rand = rng(dest.variant + 3);
    this.fresh = standard(new THREE.Color().setHSL(0.27 + rand() * 0.05, 0.55, 0.36));
    this.stubble = standard(0x9a9450);
    this.blades = [];
    for (let n = 0; n < 8; n++) {
      const blade = new THREE.Mesh(BLADE, this.fresh);
      blade.userData.height = 0.7 + rand() * 0.6;
      blade.position.set((rand() - 0.5) * 1.1, 0, (rand() - 0.5) * 1.1);
      blade.rotation.set((rand() - 0.5) * 0.4, 0, (rand() - 0.5) * 0.4);
      this.group.add(blade);
      this.blades.push(blade);
    }
    this.cut = null;
    this.sync(0, true);
  }

  sync(_, instant) {
    const cut = this.dest.parts[0].stage === finalStage('grass');
    if (cut === this.cut) return;
    this.cut = cut;
    for (const blade of this.blades) {
      const scale = blade.userData.height * (cut ? 0.2 : 1);
      blade.scale.set(1, scale, 1);
      blade.position.y = 0.375 * scale;
      blade.material = cut ? this.stubble : this.fresh;
    }
    if (cut && !instant) this.fx.debris(this.dest.x, 0.4, this.dest.z, this.fresh.color, 7, { spread: 0.8, speed: 2.2, size: 0.1 });
  }

  update() {}
}

const brickCache = new Map();
function brickTexture(cracked, rows) {
  const key = `${cracked}:${rows}`;
  if (brickCache.has(key)) return brickCache.get(key);
  const rand = rng(cracked ? 71 : 13);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#6b5a4c';
  ctx.fillRect(0, 0, 128, 128);
  for (let row = 0; row < 4; row++) {
    for (let col = -1; col < 2; col++) {
      const shade = 150 + Math.floor(rand() * 40) - (cracked ? 35 : 0);
      ctx.fillStyle = `rgb(${shade}, ${Math.floor(shade * 0.55)}, ${Math.floor(shade * 0.42)})`;
      ctx.fillRect(col * 64 + (row % 2) * 32 + 2, row * 32 + 2, 60, 28);
    }
  }
  if (cracked) {
    ctx.strokeStyle = '#17120f';
    ctx.lineWidth = 3;
    for (let n = 0; n < 4; n++) {
      let x = rand() * 128;
      let y = 0;
      ctx.beginPath();
      ctx.moveTo(x, y);
      while (y < 128) {
        x += (rand() - 0.5) * 36;
        y += 12 + rand() * 20;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1, rows);
  brickCache.set(key, texture);
  return texture;
}

// Solid stone = permanent wall. Brick with visible courses = breakable segment.
class WallView {
  constructor(dest, fx) {
    this.dest = dest;
    this.fx = fx;
    this.final = finalStage('wall');
    this.group = new THREE.Group();
    this.move();
    const rows = Math.max(1, Math.round(dest.height * 1.5));
    this.materials = dest.indestructible
      ? [standard(0x8d929b), standard(0x8d929b)]
      : [standard(0xffffff, { map: brickTexture(false, rows) }), standard(0xffffff, { map: brickTexture(true, rows) })];
    this.rubble = standard(0x8a5a45);
    this.segments = dest.parts.map(() => {
      const holder = new THREE.Group();
      this.group.add(holder);
      return { holder, stage: -1 };
    });
    dest.parts.forEach((_, i) => this.sync(i, true));
  }

  move() {
    this.group.position.set(this.dest.x, this.dest.y, this.dest.z);
  }

  sync(i, instant) {
    const part = this.dest.parts[i];
    const view = this.segments[i];
    if (view.stage === part.stage) return;
    view.stage = part.stage;
    view.holder.clear();
    const b = part.box;
    const h = this.dest.height;
    view.holder.position.set(b.cx, 0, b.cz);
    if (part.stage < this.final) {
      view.holder.add(box(this.materials[part.stage], b.hx * 2, h, b.hz * 2, 0, h / 2, 0));
    } else {
      const rand = rng(this.dest.id * 31 + i);
      for (let n = 0; n < 6; n++) {
        const s = 0.14 + rand() * 0.2;
        const rock = new THREE.Mesh(ROCK, this.rubble);
        rock.scale.set(s * (1 + rand()), s, s * (1 + rand()));
        rock.position.set((rand() - 0.5) * Math.max(0.8, b.hx * 2), s * 0.5, (rand() - 0.5) * Math.max(0.8, b.hz * 2));
        rock.rotation.y = rand() * 3;
        rock.castShadow = true;
        rock.receiveShadow = true;
        view.holder.add(rock);
      }
    }
    if (instant) return;
    const gone = part.stage === this.final;
    const x = this.dest.x + b.cx;
    const z = this.dest.z + b.cz;
    this.fx.debris(x, h * 0.5, z, 0x9a6149, gone ? 12 : 4, { spread: 1, speed: gone ? 5 : 3, size: 0.2 });
    this.fx.puff(x, h * 0.4, z, 0xb8a898, gone ? 8 : 2, { size: gone ? 1 : 0.5, spread: 1 });
  }

  update() {}
}

class CrateView {
  constructor(dest, fx) {
    this.dest = dest;
    this.fx = fx;
    this.group = new THREE.Group();
    this.move();
    const [w, h, d] = dest.size;
    // Loose masonry from a wrecked building is a crate in every rule; only the look differs.
    this.masonry = dest.look === 'rubble';
    this.wood = standard(this.masonry ? 0x9a9488 : 0xa9773f);
    this.trim = new THREE.LineBasicMaterial({ color: this.masonry ? 0x3b3833 : 0x4a3018 });
    this.holder = new THREE.Group();
    this.group.add(this.holder);
    // Outline shown while the local fighter's crosshair is on this crate.
    this.outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.12, h + 0.12, d + 0.12)), new THREE.LineBasicMaterial({ color: 0xffffff }));
    this.outline.position.y = h / 2;
    this.outline.visible = false;
    this.group.add(this.outline);
    this.broken = null;
    this.sync(0, true);
  }

  move() {
    this.group.position.set(this.dest.x, this.dest.y, this.dest.z);
  }

  highlight(ok) {
    this.outline.visible = ok !== null && !this.broken;
    if (ok !== null) this.outline.material.color.set(ok ? 0x7dffa0 : 0xff5a4a);
  }

  sync(_, instant) {
    const broken = this.dest.parts[0].stage === finalStage('crate');
    if (broken === this.broken) return;
    this.broken = broken;
    this.holder.clear();
    const [w, h, d] = this.dest.size;
    if (!broken) {
      this.holder.add(box(this.wood, w, h, d, 0, h / 2, 0));
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w * 1.01, h * 1.01, d * 1.01)), this.trim);
      edges.position.y = h / 2;
      this.holder.add(edges);
      if (this.masonry) {
        // Broken-off lumps on top, so it reads as a chunk of wall rather than a grey box.
        const rand = rng(this.dest.id + 11);
        for (let n = 0; n < 3; n++) {
          const lump = new THREE.Mesh(ROCK, this.wood);
          lump.scale.set(0.16 + rand() * 0.14, 0.1 + rand() * 0.08, 0.16 + rand() * 0.14);
          lump.position.set((rand() - 0.5) * w * 0.6, h + 0.04, (rand() - 0.5) * d * 0.6);
          lump.rotation.y = rand() * 3;
          lump.castShadow = true;
          this.holder.add(lump);
        }
        return;
      }
      for (const side of [-1, 1]) {
        const slat = box(standard(0x7d5529), w * 0.12, h * 1.25, 0.03, 0, h / 2, side * (d / 2 + 0.01));
        slat.rotation.z = 0.75;
        this.holder.add(slat);
      }
      return;
    }
    const rand = rng(this.dest.id + 5);
    for (let n = 0; n < 5; n++) {
      const plank = box(this.wood, w * 0.9, 0.05, 0.16, (rand() - 0.5) * w * 0.5, 0.03 + n * 0.02, (rand() - 0.5) * d * 0.8);
      plank.rotation.y = rand() * 3;
      this.holder.add(plank);
    }
    if (!instant) this.fx.debris(this.dest.x, this.dest.y + h / 2, this.dest.z, this.wood.color, 10, { spread: w, speed: 4, size: 0.18 });
  }

  update() {}
}

const VIEWS = { building: BuildingView, house: CityBuildingView, fixture: CityFixtureView, tree: TreeView, grass: GrassView, wall: WallView, crate: CrateView };
const POLE_GEOMETRY = [new THREE.SphereGeometry(1, 14, 10), new THREE.OctahedronGeometry(1.15, 0)];
const WORN_POLE = new THREE.Color(0x2a2a2e);
const UP = new THREE.Vector3(0, 1, 0);

export class Renderer {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 300);
    this.camera.position.set(0, 22, 26);
    this.camera.lookAt(0, 0, 0);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x555048, 1.5));
    const sun = new THREE.DirectionalLight(0xfff2dd, 2.2);
    sun.position.set(25, 40, 15);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -36, right: 36, top: 36, bottom: -36, near: 1, far: 120 });
    sun.shadow.camera.updateProjectionMatrix();
    // Without a bias, large flat surfaces shadow themselves in ripples.
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.04;
    this.scene.add(sun);

    this.groundMaterial = standard(0x555555, { roughness: 1 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), this.groundMaterial);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    this.world = new THREE.Group();
    this.actors = new THREE.Group();
    this.scene.add(this.world, this.actors);
    this.fx = new Effects(this.scene);
    // Faint marker where the local fighter's next magnet ball would hang in the air.
    this.ghost = new THREE.Mesh(POLE_GEOMETRY[0], new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3, depthWrite: false }));
    this.ghost.scale.setScalar(CONFIG.magnet.ballRadius);
    this.ghost.visible = false;
    this.scene.add(this.ghost);
    this.magnetSlot = -1;
    this.fighters = [];
    this.views = [];
    this.destructibles = [];
    this.players = [];
    this.magnets = new Map();
    this.bolts = new Map();
    this.localSlot = -1;
    this.viewYaw = 0;
    this.viewPitch = 0;
    // Eased towards the local fighter's stance so the camera sinks into a crouch instead of snapping.
    this.viewStance = 1;
    this.half = 16;
    this.healPuffAt = 0;
    this.healSoundAt = 0;
    this.setLook('courtyard');

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
  }

  setLook(stageId) {
    const look = STAGE_LOOK[stageId];
    this.scene.background = new THREE.Color(look.sky);
    this.scene.fog = new THREE.Fog(look.sky, 60, 160);
    this.groundMaterial.color.set(look.ground);
  }

  loadStage(state, localSlot) {
    this.localSlot = localSlot;
    this.magnetSlot = state.players[localSlot]?.loadout.actives.indexOf('magnet') ?? -1;
    this.half = state.half;
    this.disposeStreets?.();
    for (const view of this.views) view.dispose?.();
    this.world.clear();
    this.actors.clear();
    this.fx.clear();
    this.magnets.clear();
    this.bolts.clear();
    this.setLook(state.stage);
    if (state.stage === 'city') this.addStreet();
    const grid = new THREE.GridHelper(state.half * 2, state.half, 0x000000, 0x000000);
    grid.material.transparent = true;
    grid.material.opacity = 0.12;
    grid.position.y = 0.01;
    if (state.stage !== 'city') this.world.add(grid);
    else { grid.geometry.dispose(); grid.material.dispose(); }

    this.destructibles = [];
    this.views = [];
    for (const dest of state.destructibles) this.addDestructible(dest);

    this.fighters = state.players.map((p, slot) => {
      const color = TEAM_COLORS[p.team];
      const fighter = new FighterView(color, state.skins[slot]);
      fighter.setState(p, true);
      this.actors.add(fighter.root);
      // Textured skins do not wear the team colour, so the ground under each fighter does.
      const teamRing = new THREE.Mesh(new THREE.RingGeometry(0.36, 0.44, 28), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }));
      teamRing.rotation.x = -Math.PI / 2;
      teamRing.position.y = 0.03;
      fighter.root.add(teamRing);
      // Ring shown above a fighter who is being marked for a swap.
      fighter.markRing = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.05, 6, 20), new THREE.MeshBasicMaterial({ color: 0xffe14a }));
      fighter.markRing.position.y = 2.25;
      fighter.markRing.rotation.x = Math.PI / 2;
      fighter.root.add(fighter.markRing);
      // Ring at the feet of the fighter under the local crosshair (swap targeting).
      fighter.aimRing = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.6, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
      fighter.aimRing.rotation.x = -Math.PI / 2;
      fighter.aimRing.position.y = 0.04;
      fighter.root.add(fighter.aimRing);
      // Siphon tether from this fighter to its target.
      fighter.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), new THREE.MeshBasicMaterial({ color: 0x8fe8ff, transparent: true }));
      this.actors.add(fighter.beam);
      // Ground ring showing how far this fighter's magnet pair would currently reach.
      fighter.blastRing = new THREE.Mesh(new THREE.RingGeometry(0.96, 1, 48), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.8 }));
      fighter.blastRing.rotation.x = -Math.PI / 2;
      this.actors.add(fighter.blastRing);
      fighter.slot = slot;
      return fighter;
    });
    this.players = state.players;
    this.syncEntities(state);
    if (localSlot >= 0) {
      this.viewYaw = state.players[localSlot].yaw;
      this.viewPitch = 0;
    }
  }

  addStreet() {
    this.disposeStreets = addCityStreets(this.world, this.half);
  }

  // Also called mid-match, when a wrecked building leaves a loose block behind.
  addDestructible(dest) {
    if (this.views[dest.id]) return;
    const view = new VIEWS[dest.kind](dest, this.fx);
    this.world.add(view.group);
    this.destructibles[dest.id] = dest;
    this.views[dest.id] = view;
  }

  setView(yaw, pitch) {
    this.viewYaw = yaw;
    this.viewPitch = pitch;
  }

  syncEntities(snap) {
    const sync = (map, items, keyOf, create) => {
      const alive = new Set();
      for (const item of items) {
        const key = keyOf(item);
        alive.add(key);
        let entry = map.get(key);
        if (!entry) {
          entry = { mesh: create(item) };
          entry.mesh.position.set(item.x, item.y, item.z);
          this.actors.add(entry.mesh);
          map.set(key, entry);
        }
        entry.data = item;
      }
      for (const [key, entry] of map) {
        if (alive.has(key)) continue;
        this.actors.remove(entry.mesh);
        entry.mesh.material.dispose();
        map.delete(key);
      }
    };
    sync(this.magnets, snap.magnets, (m) => `${m.o}:${m.k}`, (m) => {
      const color = TEAM_COLORS[this.players[m.o].team];
      const mesh = new THREE.Mesh(POLE_GEOMETRY[m.k], new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.4, roughness: 0.3 }));
      mesh.castShadow = true;
      return mesh;
    });
    sync(this.bolts, snap.bolts, (b) => b.id, (b) => {
      const color = new THREE.Color(TEAM_COLORS[this.players[b.o].team]).lerp(new THREE.Color(0xffffff), 0.55);
      return new THREE.Mesh(BALL, new THREE.MeshBasicMaterial({ color }));
    });
  }

  applySnapshot(snap) {
    this.players = snap.players;
    snap.players.forEach((p, slot) => this.fighters[slot]?.setState(p, false));
    for (const dest of snap.spawned) this.addDestructible(dest);
    // A flattened storey changes dozens of pieces at once: one big effect instead of one each.
    const collapsing = new Set(snap.events.filter((e) => e.type === 'collapse').map((e) => e.d));
    for (const update of snap.parts) {
      const dest = this.destructibles[update.d];
      if (!dest) continue;
      const part = dest.parts[update.p];
      part.hp = update.hp;
      part.stage = update.stage;
      part.yaw = update.yaw;
      part.solid = update.solid;
      part.box.cy = update.cy;
      part.box.hy = update.hy;
      this.views[update.d].sync(update.p, false, collapsing.has(update.d));
    }
    for (const update of snap.moved) {
      const dest = this.destructibles[update.d];
      if (!dest) continue;
      Object.assign(dest, { x: update.x, y: update.y, z: update.z });
      this.views[update.d].move?.();
    }
    this.syncEntities(snap);
    for (const event of snap.events) this.onEvent(event);
  }

  onEvent(e) {
    play(e.type);
    const fx = this.fx;
    if (e.type === 'hit') {
      fx.puff(e.x, e.y, e.z, 0xffe07a, 4, { size: 0.35, rise: 0.3, life: 0.25, spread: 0.4 });
      this.fighters[e.slot]?.flinch();
    } else if (e.type === 'block') {
      this.fighters[e.slot]?.flashShield();
    } else if (e.type === 'guardBreak') {
      const p = this.players[e.slot];
      fx.debris(p.x, p.y + 1.2, p.z, 0x9fd8ff, 10, { spread: 0.6, speed: 4, size: 0.12 });
    } else if (e.type === 'boltHit') {
      fx.puff(e.x, e.y, e.z, 0xffffff, 3, { size: 0.25, rise: 0.2, life: 0.2, spread: 0.2 });
    } else if (e.type === 'explode') {
      fx.blast(e.x, e.y, e.z, e.r, TEAM_COLORS[this.players[e.slot].team]);
      fx.puff(e.x, e.y + 0.3, e.z, 0x55504a, 10, { size: e.r * 0.45, spread: e.r, life: 1.1 });
    } else if (e.type === 'fizzle' || e.type === 'magnetBreak') {
      fx.puff(e.x, e.y, e.z, 0x9aa0aa, 5, { size: 0.4, spread: 0.5, life: 0.5 });
    } else if (e.type === 'magnetHit') {
      fx.puff(e.x, e.y, e.z, TEAM_COLORS[this.players[e.slot].team], 3, { size: 0.25, rise: 0.2, life: 0.25, spread: 0.3 });
    } else if (e.type === 'collapse') {
      const dest = this.destructibles[e.d];
      const y = e.level * dest.floorHeight;
      this.views[e.d].collapse(e.floors);
      fx.puff(dest.x, y + 1, dest.z, 0xb7aa91, 26, { size: 2.4, spread: 13, life: 1.8, rise: 0.7 });
      fx.debris(dest.x, y + 1.5, dest.z, 0x8f8a80, 36, { spread: 11, speed: 5, size: 0.32 });
    } else if (e.type === 'dash') {
      fx.puff(e.x, e.y + 0.9, e.z, 0xdfe8f5, 6, { size: 0.45, rise: 0.1, life: 0.35, spread: 0.7 });
    } else if (e.type === 'swap') {
      fx.column(e.ax, e.ay, e.az);
      fx.column(e.bx, e.by, e.bz);
    }
  }

  // Screen position (CSS pixels) of the point just above a fighter's head, for name plates.
  screenPoint(slot) {
    const fighter = this.fighters[slot];
    if (!fighter) return null;
    const point = fighter.root.position.clone();
    point.y += 2.2;
    const depth = point.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
    point.project(this.camera);
    return { x: (point.x * 0.5 + 0.5) * window.innerWidth, y: (-point.y * 0.5 + 0.5) * window.innerHeight, front: depth < 0 };
  }

  toggleDebug() {
    for (const f of this.fighters) f.debug.visible = !f.debug.visible;
  }

  updateActors(dt, time) {
    const local = this.players[this.localSlot];
    const puffNow = time > this.healPuffAt;
    if (puffNow) this.healPuffAt = time + 0.18;
    for (const view of this.views) view.highlight?.(null);
    if (local?.aim?.kind === 'crate') this.views[local.aim.id]?.highlight(local.aim.ok);

    this.fighters.forEach((fighter, slot) => {
      const p = this.players[slot];
      const mine = slot === this.localSlot;
      fighter.viewYaw = mine ? this.viewYaw : null;
      fighter.viewPitch = mine ? this.viewPitch : null;
      fighter.update(dt, time);

      fighter.markRing.visible = this.players.some((o) => o.mark === slot);
      fighter.markRing.rotation.z = time * 6;
      const aimed = local?.aim?.kind === 'player' && local.aim.id === slot;
      fighter.aimRing.visible = aimed;
      if (aimed) fighter.aimRing.material.color.set(local.aim.ok ? 0x7dffa0 : 0xff5a4a);

      const target = p.siphon ? this.fighters[p.siphon.target] : null;
      fighter.beam.visible = Boolean(target);
      if (target) {
        const a = fighter.root.position.clone().setY(fighter.root.position.y + 1.2);
        const b = target.root.position.clone().setY(target.root.position.y + 1.1);
        const span = b.clone().sub(a);
        fighter.beam.position.copy(a).addScaledVector(span, 0.5);
        fighter.beam.quaternion.setFromUnitVectors(UP, span.clone().normalize());
        const wobble = p.siphon.active ? 1 + Math.sin(time * 30) * 0.5 : 0.4;
        fighter.beam.scale.set(wobble, span.length(), wobble);
        fighter.beam.material.opacity = p.siphon.active ? 0.95 : 0.4;
      }

      if (p.healing && puffNow) healMotes(this.fx, fighter.root.position);

      // Magnet pair: pulse faster and glow brighter as the charge builds.
      const balls = [0, 1].map((k) => this.magnets.get(`${slot}:${k}`));
      const paired = balls[0] && balls[1];
      // Visual intensity saturates, but the ring below keeps showing the true, uncapped reach.
      const charge = Math.min(1, p.mag.charge / 10);
      const pulse = paired ? 1 + Math.sin(time * (5 + charge * 22)) * (0.08 + charge * 0.17) : 1;
      for (const ball of balls) {
        if (!ball) continue;
        ball.mesh.position.lerp(new THREE.Vector3(ball.data.x, ball.data.y, ball.data.z), 1 - Math.exp(-dt * 40));
        ball.mesh.scale.setScalar(ball.data.r * pulse);
        ball.mesh.rotation.y = time * 2;
        // A ball that has taken hits goes dull, so it reads as close to breaking.
        ball.mesh.material.color.set(TEAM_COLORS[p.team]).lerp(WORN_POLE, 1 - ball.data.hp);
        ball.mesh.material.emissive.copy(ball.mesh.material.color);
        ball.mesh.material.emissiveIntensity = paired ? 0.5 + charge * 2.5 : 0.25;
      }
      fighter.blastRing.visible = Boolean(paired) && !p.mag.flying;
      if (fighter.blastRing.visible) {
        const [a, b] = balls.map((ball) => ball.data);
        const { radius } = magnetPower(p.mag.charge);
        // Level with the blast centre: on the ground for a grounded pair, up in the air for a floating one.
        fighter.blastRing.position.set((a.x + b.x) / 2, Math.max(0.05, (a.y + b.y) / 2 - a.r), (a.z + b.z) / 2);
        fighter.blastRing.scale.setScalar(radius);
      }
    });
    this.updateGhost(local);
    if (time > this.healSoundAt && this.players.some((p) => p.healing)) {
      this.healSoundAt = time + 0.55;
      play('heal');
    }

    for (const bolt of this.bolts.values()) {
      bolt.mesh.position.lerp(new THREE.Vector3(bolt.data.x, bolt.data.y, bolt.data.z), 1 - Math.exp(-dt * 45));
      bolt.mesh.scale.setScalar(CONFIG.bolt.radius);
    }
  }

  // On a surface the crosshair already shows where the ball goes, so the marker is only drawn
  // for a ball that would float. Red means the throw would be refused.
  updateGhost(p) {
    const me = this.fighters[this.localSlot];
    const ready = me && p && this.magnetSlot >= 0 && p.hp > 0 && p.mag.count < 2 && !p.mag.flying && p.cd[this.magnetSlot] <= 0;
    const at = ready ? { x: me.root.position.x, y: me.root.position.y, z: me.root.position.z, crouching: p.crouch } : null;
    const spot = ready ? magnetSpot({ destructibles: this.destructibles }, at, this.viewYaw, this.viewPitch) : null;
    this.ghost.visible = Boolean(spot && !spot.hit);
    if (!this.ghost.visible) return;
    const placed = [0, 1].map((k) => this.magnets.get(`${this.localSlot}:${k}`));
    const other = placed.find(Boolean)?.data;
    const tooClose = other && Math.hypot(other.x - spot.x, other.y - spot.y, other.z - spot.z) < CONFIG.magnet.minSeparation;
    this.ghost.geometry = POLE_GEOMETRY[placed[0] ? 1 : 0];
    this.ghost.position.set(spot.x, spot.y, spot.z);
    this.ghost.material.color.set(spot.clear && !tooClose ? TEAM_COLORS[p.team] : 0xff5a4a);
  }

  updateCamera(dt) {
    const me = this.fighters[this.localSlot];
    if (!me) {
      this.camera.position.set(0, this.half * 1.5, this.half * 1.5);
      this.camera.lookAt(0, 0, 0);
      return;
    }
    const stance = this.players[this.localSlot]?.crouch ? BODY.crouch : 1;
    this.viewStance += (stance - this.viewStance) * (1 - Math.exp(-dt * 14));
    const { origin, dir } = cameraRay(me.root.position, this.viewYaw, this.viewPitch);
    origin.y -= CAMERA.up * (1 - this.viewStance);
    // Pull the camera in along its own line of sight when a wall or the ground is behind the
    // fighter. Sliding along the view ray keeps the crosshair on exactly the same aim line.
    const pivot = { x: origin.x + dir.x * CAMERA.back, y: origin.y + dir.y * CAMERA.back, z: origin.z + dir.z * CAMERA.back };
    const behind = raycast({ destructibles: this.destructibles }, pivot, { x: -dir.x, y: -dir.y, z: -dir.z }, CAMERA.back);
    const back = Math.max(0.3, behind.dist - 0.25);
    this.camera.position.set(pivot.x - dir.x * back, pivot.y - dir.y * back, pivot.z - dir.z * back);
    this.camera.lookAt(pivot.x + dir.x, pivot.y + dir.y, pivot.z + dir.z);
  }

  frame(dt, time) {
    this.updateActors(dt, time);
    for (const view of this.views) view.update(dt);
    this.fx.update(dt);
    this.updateCamera(dt);
    this.renderer.render(this.scene, this.camera);
  }
}

// Rising green motes around a healing fighter.
function healMotes(effects, at) {
  effects.puff(at.x, at.y + 0.4, at.z, 0x6dff8f, 2, { size: 0.16, rise: 1.6, life: 0.7, spread: 0.9 });
}
