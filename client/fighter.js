import * as THREE from 'three';
import { SNAPSHOT_EVERY, DT } from '/shared/constants.js';
import { TICK_RATE } from '/shared/constants.js';
import { CONFIG } from '/shared/config.js';
import { BODY } from '/shared/characters.js';
import { loadSkin, FOOT_FLEX_LIMIT } from './mixamo.js';

const BOX = new THREE.BoxGeometry(1, 1, 1);
const BALL = new THREE.SphereGeometry(1, 10, 8);

// Joint angles in radians. Limbs hang straight down at 0; negative shoulder/hip angles swing
// the limb forward, negative elbow angles curl the forearm up, positive knee angles fold the shin back.
// L is the lead (left) side of an orthodox fighting stance. Every rig implements apply(pose).
const STANCE = {
  bodyX: 0, lift: 0, shift: 0, spineX: 0.14, spineY: -0.32, headX: 0,
  shLx: -0.8, shLz: 0.22, elL: -1.85,
  shRx: -0.45, shRz: -0.22, elR: -2.2,
  hipL: -0.32, knL: 0.5, hipR: 0.18, knR: 0.45,
};
// A low squat on both feet: the leg angles are chosen so both feet reach the ground together,
// and the body sits back (shift) so its bulk stays over the hurtboxes despite the forward lean.
const SQUAT = { shift: -0.18, spineX: 0.55, headX: -0.3, hipL: -1.7, knL: 2.3, hipR: -1.15, knR: 2.5 };
// Going up: lead knee driven high, rear leg trailing, arms thrown up. Coming down: legs reaching
// for the ground, arms out for balance. One leg stays long so the body keeps its standing height.
const RISE = { spineX: 0.02, hipL: -1.2, knL: 1.65, hipR: 0.3, knR: 0.3, shLx: -2.5, shRx: -2.1, shLz: 0.3, shRz: -0.3, elL: -0.8, elR: -0.9 };
const FALL = { spineX: 0.24, hipL: -0.6, knL: 0.95, hipR: -0.15, knR: 0.65, shLx: -1.1, shRx: -0.9, shLz: 0.95, shRz: -0.95, elL: -0.55, elR: -0.55 };
const LANDING_SECONDS = 0.22;

const standard = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });

function shape(geometry, material, x, y, z, sx = 1, sy = sx, sz = sx) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

const tube = (top, bottom, length) => new THREE.CylinderGeometry(top, bottom, length, 12);

// Built from primitives; shown until the Mixamo model has loaded, or if it fails to load.
class PrimitiveRig {
  static THIGH = 0.44;
  static SHIN = 0.4;
  static FOOT = 0.065;
  static HIP_DROP = 0.02;
  static UPPER_ARM = 0.3;
  static FOREARM = 0.27;

  constructor(color) {
    const { THIGH, SHIN, FOOT, HIP_DROP, UPPER_ARM, FOREARM } = PrimitiveRig;
    const skin = standard(0xd6a077, { roughness: 0.55 });
    const gear = standard(color, { roughness: 0.5 });
    const dark = standard(0x1c1e25);
    const wrap = standard(0xe9e4d8);

    this.group = new THREE.Group();
    this.hips = new THREE.Group();
    this.spine = new THREE.Group();
    this.spine.position.y = 0.08;
    this.group.add(this.hips);
    this.hips.add(this.spine);

    this.hips.add(shape(tube(0.17, 0.2, 0.22), gear, 0, -0.03, 0, 1, 1, 0.72));
    this.hips.add(shape(tube(0.176, 0.176, 0.05), dark, 0, 0.085, 0, 1, 1, 0.72));

    this.spine.add(shape(tube(0.215, 0.165, 0.3), skin, 0, 0.15, 0, 1, 1, 0.68));
    this.spine.add(shape(BALL, skin, 0, 0.38, 0, 0.25, 0.2, 0.17));
    for (const side of [-1, 1]) {
      this.spine.add(shape(BALL, skin, side * 0.11, 0.41, 0.105, 0.125, 0.085, 0.07));
      for (let row = 0; row < 3; row++) this.spine.add(shape(BALL, skin, side * 0.048, 0.26 - row * 0.075, 0.118 - row * 0.006, 0.045, 0.032, 0.024));
    }
    this.spine.add(shape(BALL, skin, 0, 0.52, -0.03, 0.17, 0.07, 0.1));
    this.spine.add(shape(tube(0.06, 0.072, 0.1), skin, 0, 0.58, 0));

    this.head = new THREE.Group();
    this.head.position.y = 0.68;
    this.spine.add(this.head);
    this.head.add(shape(BALL, skin, 0, 0, 0, 0.105, 0.125, 0.115));
    this.head.add(shape(new THREE.SphereGeometry(1, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5), dark, 0, 0.02, -0.012, 0.11, 0.118, 0.12));
    const band = shape(new THREE.TorusGeometry(0.107, 0.016, 6, 20), gear, 0, 0.035, 0);
    band.rotation.x = Math.PI / 2;
    this.head.add(band);
    this.head.add(shape(BOX, dark, 0, 0.005, 0.104, 0.15, 0.018, 0.03));
    for (const side of [-1, 1]) this.head.add(shape(BOX, dark, side * 0.04, -0.02, 0.105, 0.03, 0.014, 0.02));
    this.head.add(shape(BOX, skin, 0, -0.04, 0.112, 0.026, 0.045, 0.03));

    const arm = (side) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.26, 0.46, 0);
      this.spine.add(shoulder);
      shoulder.add(shape(BALL, skin, 0, 0, 0, 0.095));
      shoulder.add(shape(tube(0.078, 0.062, UPPER_ARM), skin, 0, -UPPER_ARM / 2, 0));
      shoulder.add(shape(BALL, skin, 0, -0.13, 0.03, 0.066, 0.11, 0.068));
      const elbow = new THREE.Group();
      elbow.position.y = -UPPER_ARM;
      shoulder.add(elbow);
      elbow.add(shape(BALL, skin, 0, 0, 0, 0.058));
      elbow.add(shape(tube(0.066, 0.05, FOREARM), skin, 0, -FOREARM / 2, 0));
      elbow.add(shape(tube(0.055, 0.055, 0.08), wrap, 0, -FOREARM + 0.035, 0));
      elbow.add(shape(BALL, gear, 0, -FOREARM - 0.05, 0, 0.078, 0.09, 0.085));
      return { shoulder, elbow };
    };
    const leg = (side) => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.1, -HIP_DROP, 0);
      this.hips.add(hip);
      hip.add(shape(tube(0.1, 0.072, THIGH), skin, 0, -THIGH / 2, 0));
      hip.add(shape(tube(0.108, 0.096, 0.2), gear, 0, -0.1, 0));
      const knee = new THREE.Group();
      knee.position.y = -THIGH;
      hip.add(knee);
      knee.add(shape(BALL, skin, 0, 0, 0, 0.07));
      knee.add(shape(tube(0.07, 0.048, SHIN), skin, 0, -SHIN / 2, 0));
      knee.add(shape(BALL, skin, 0, -0.13, -0.03, 0.06, 0.12, 0.065));
      const foot = new THREE.Group();
      foot.position.y = -SHIN;
      knee.add(foot);
      foot.add(shape(tube(0.052, 0.052, 0.08), wrap, 0, 0.02, 0));
      foot.add(shape(BOX, dark, 0, -FOOT / 2, 0.05, 0.1, FOOT, 0.25));
      return { hip, knee, foot };
    };
    this.armL = arm(1);
    this.armR = arm(-1);
    this.legL = leg(1);
    this.legR = leg(-1);
  }

  apply(p) {
    const { THIGH, SHIN, FOOT, HIP_DROP } = PrimitiveRig;
    this.spine.rotation.set(p.spineX, p.spineY, 0);
    this.head.rotation.set(p.headX, -p.spineY * 0.8, 0);
    this.armL.shoulder.rotation.set(p.shLx, 0, p.shLz);
    this.armL.elbow.rotation.x = p.elL;
    this.armR.shoulder.rotation.set(p.shRx, 0, p.shRz);
    this.armR.elbow.rotation.x = p.elR;
    let reach = 0;
    for (const [leg, hip, knee] of [[this.legL, p.hipL, p.knL], [this.legR, p.hipR, p.knR]]) {
      leg.hip.rotation.x = hip;
      leg.knee.rotation.x = knee;
      // Feet stay flat while standing, but follow the leg when it is raised for a kick.
      leg.foot.rotation.x = -Math.min(Math.max(hip + knee, -FOOT_FLEX_LIMIT), FOOT_FLEX_LIMIT);
      reach = Math.max(reach, THIGH * Math.cos(hip) + SHIN * Math.cos(hip + knee));
    }
    // Keep the lower foot planted: the pelvis rides at whatever height the legs can reach.
    this.hips.position.y = reach + FOOT + HIP_DROP;
  }
}

const MELEE = {
  start: Math.round(CONFIG.melee.startup * TICK_RATE),
  end: Math.round((CONFIG.melee.startup + CONFIG.melee.active) * TICK_RATE),
};

export class FighterView {
  constructor(color, skin) {
    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.root.add(this.body);
    this.rig = new PrimitiveRig(color);
    this.body.add(this.rig.group);
    loadSkin(skin)
      .then((model) => {
        this.body.remove(this.rig.group);
        this.rig = model.createRig(color);
        this.body.add(this.rig.group);
      })
      .catch((err) => console.warn('角色模型加载失败，使用备用模型：', err));

    // Guard: a curved shield in front, so a raised block reads by shape as well as pose.
    this.shield = new THREE.Mesh(
      new THREE.CylinderGeometry(0.75, 0.75, 1.5, 16, 1, true, -1.1, 2.2),
      new THREE.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.shield.position.y = 1.05;
    this.shield.visible = false;
    this.root.add(this.shield);
    this.shieldFlash = 0;

    this.debug = new THREE.Group();
    this.debug.visible = false;
    const hurtMaterial = new THREE.MeshBasicMaterial({ color: 0x35e06a, wireframe: true });
    this.hurtMeshes = BODY.hurtboxes.map((hb) => {
      const length = hb.y1 - hb.y0;
      const geometry = length > 0 ? new THREE.CapsuleGeometry(hb.r, length, 3, 10) : new THREE.SphereGeometry(hb.r, 10, 8);
      const mesh = new THREE.Mesh(geometry, hurtMaterial);
      this.debug.add(mesh);
      return mesh;
    });
    this.hitMesh = new THREE.Mesh(BALL, new THREE.MeshBasicMaterial({ color: 0xff3030, wireframe: true }));
    this.debug.add(this.hitMesh);
    this.root.add(this.debug);

    this.state = null;
    this.speed = 0;
    this.climb = 0;
    // Off the ground for real (a jump or a drop), as opposed to the small hops of walking downstairs.
    this.aloft = false;
    this.landing = 0;
    // The local fighter turns with the mouse immediately instead of waiting for the server echo.
    this.viewYaw = null;
    this.viewPitch = null;
    this.pose = { ...STANCE };
    this.rig.apply(this.pose);
  }

  setState(state, snap) {
    if (this.state && !snap) {
      this.speed = Math.hypot(state.x - this.state.x, state.z - this.state.z) / (SNAPSHOT_EVERY * DT);
      const before = this.climb;
      this.climb = (state.y - this.state.y) / (SNAPSHOT_EVERY * DT);
      // Touching down from a real fall: the legs give for a moment. The last interval may be
      // mostly ground contact, so the one before it counts too.
      if (this.aloft && !state.air && Math.min(before, this.climb) < -3) this.landing = 1;
      if (!state.air) this.aloft = false;
      else if (this.climb > 1 || this.climb < -4) this.aloft = true;
    }
    this.state = state;
    if (snap) {
      this.root.position.set(state.x, state.y, state.z);
      this.root.rotation.y = state.yaw;
      this.speed = 0;
      this.climb = 0;
      this.aloft = false;
      this.landing = 0;
      this.pose = { ...STANCE };
    }
  }

  flinch() {
    this.pose.spineX = -0.45;
    this.pose.headX = -0.3;
  }

  flashShield() {
    this.shieldFlash = 1;
  }

  targetPose(s, time) {
    const p = { ...STANCE, ...(s.crouch && s.st !== 'ko' ? SQUAT : null) };
    const stride = Math.sin(time * 11) * Math.min(1, this.speed / 5) * (s.crouch ? 0.6 : 1);
    const step = () => {
      p.hipL += 0.6 * stride;
      p.hipR -= 0.6 * stride;
      p.knL += 0.7 * Math.max(0, stride);
      p.knR += 0.7 * Math.max(0, -stride);
    };
    // Lean with the aim so looking up or down is visible to others.
    p.spineX -= (this.viewPitch ?? s.pitch) * 0.35;

    if (s.st === 'ko') {
      return { ...p, bodyX: -Math.PI / 2, lift: 0.16, spineX: 0, spineY: 0, shLx: 0, shRx: 0, shLz: 1, shRz: -1, elL: -0.3, elR: -0.3, hipL: -0.1, hipR: 0.05, knL: 0.15, knR: 0.3 };
    }
    if (s.st === 'melee') {
      step();
      if (s.af < MELEE.start - 1) Object.assign(p, { spineY: -0.5, shRx: 0.15, elR: -2.45 });
      else if (s.af < MELEE.end + 5) Object.assign(p, { spineX: p.spineX + 0.1, spineY: 0.6, shRx: -1.5, shRz: 0, elR: -0.05, shLx: -0.6, elL: -2.2, hipR: p.hipR + 0.2 });
      return p;
    }
    if (s.st === 'block') {
      step();
      return { ...p, spineX: 0.26, spineY: -0.1, headX: 0.2, shLx: -1.3, shRx: -1.3, shLz: -0.28, shRz: 0.28, elL: -2.05, elR: -2.05, hipL: p.hipL - 0.15, knL: p.knL + 0.25, knR: p.knR + 0.2 };
    }
    if (s.st === 'heal') {
      step();
      // Hunched over clasped hands: unmistakably not a guard.
      return { ...p, spineX: 0.42, spineY: 0, headX: 0.35, shLx: -0.75, shRx: -0.75, shLz: -0.4, shRz: 0.4, elL: -1.9, elR: -1.9, hipL: p.hipL - 0.25, knL: p.knL + 0.55, hipR: p.hipR - 0.3, knR: p.knR + 0.5 };
    }
    if (s.st === 'siphon') {
      step();
      return { ...p, spineX: 0.2, spineY: 0, shLx: -1.45, shRx: -1.45, shLz: 0.12, shRz: -0.12, elL: -0.15, elR: -0.15 };
    }
    if (this.aloft) {
      // A crouched jump stays tucked: that is all the low hitbox leaves room for.
      if (s.crouch) return p;
      const rising = Math.min(1, Math.max(0, (this.climb + 2) / 4));
      for (const key in RISE) p[key] = FALL[key] + (RISE[key] - FALL[key]) * rising;
      return p;
    }
    step();
    // Lean into a run; a sprint leans further.
    p.spineX += 0.06 * Math.min(1, this.speed / 5) + 0.22 * Math.min(1, Math.max(0, this.speed - 5.5) / 2);
    return p;
  }

  // Which animation clip (if one was supplied) should cover the current state.
  clipRequest(s) {
    if (s.st === 'melee') return { name: 'light', once: true, seconds: CONFIG.melee.interval, restart: s.af <= SNAPSHOT_EVERY };
    if (s.st === 'ko') return { name: 'ko', once: true };
    if (s.st === 'block' || s.st === 'heal' || s.st === 'siphon') return { name: s.st };
    if (s.crouch) return { name: 'crouch' };
    if (this.aloft) return { name: 'jump' };
    return { name: this.speed > 0.5 ? 'walk' : 'idle' };
  }

  update(dt, time) {
    const s = this.state;
    if (!s) return;
    const k = 1 - Math.exp(-dt * 30);
    this.root.position.lerp(new THREE.Vector3(s.x, s.y, s.z), k);
    if (this.viewYaw !== null && s.st !== 'ko') {
      this.root.rotation.y = this.viewYaw;
    } else {
      const turn = s.yaw - this.root.rotation.y;
      this.root.rotation.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * k;
    }

    const target = this.targetPose(s, time);
    this.landing = Math.max(0, this.landing - dt / LANDING_SECONDS);
    if (this.landing > 0 && s.st !== 'ko') {
      target.hipL -= 0.55 * this.landing;
      target.knL += 1.0 * this.landing;
      target.hipR -= 0.5 * this.landing;
      target.knR += 1.0 * this.landing;
      target.spineX += 0.25 * this.landing;
    }
    const blend = 1 - Math.exp(-dt * (s.st === 'melee' ? 45 : 20));
    for (const key in target) this.pose[key] += (target[key] - this.pose[key]) * blend;

    const clipDriven = this.rig.playClip?.(this.clipRequest(s), dt) ?? false;
    // A supplied clip animates the whole body itself, including falling over.
    this.body.rotation.x = clipDriven ? 0 : this.pose.bodyX;
    this.body.position.y = clipDriven ? 0 : this.pose.lift;
    this.body.position.z = clipDriven ? 0 : this.pose.shift;
    if (!clipDriven) this.rig.apply(this.pose);

    this.shieldFlash = Math.max(0, this.shieldFlash - dt * 5);
    const stance = s.crouch ? BODY.crouch : 1;
    this.shield.position.y = 1.05 * stance;
    this.shield.scale.y = stance;
    // A broken guard shows as a flickering red shield until it can be raised again.
    this.shield.visible = s.st === 'block' || this.shieldFlash > 0 || s.broken;
    this.shield.material.color.set(s.broken ? 0xff4a3a : 0x9fd8ff);
    this.shield.material.opacity = s.broken ? 0.12 + 0.12 * Math.sin(time * 18) : 0.25 + this.shieldFlash * 0.6;

    BODY.hurtboxes.forEach((hb, i) => {
      const span = hb.y1 - hb.y0 + hb.r * 2;
      this.hurtMeshes[i].position.y = ((hb.y0 + hb.y1) / 2) * stance;
      this.hurtMeshes[i].scale.y = ((hb.y1 - hb.y0) * stance + hb.r * 2) / span;
    });
    this.hitMesh.visible = s.st === 'melee' && s.af >= MELEE.start && s.af < MELEE.end;
    if (this.hitMesh.visible) {
      const pitch = this.viewPitch ?? s.pitch;
      this.hitMesh.scale.setScalar(CONFIG.melee.radius);
      this.hitMesh.position.set(0, BODY.shoulder * stance + Math.sin(pitch) * CONFIG.melee.reach, Math.cos(pitch) * CONFIG.melee.reach);
    }
  }
}
