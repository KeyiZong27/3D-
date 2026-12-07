import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { BODY, SKINS, DEFAULT_SKIN } from '/shared/characters.js';

const CHARACTER_DIR = '/client/assets/characters';
const ANIMATION_DIR = '/client/assets/animations';
const CROSSFADE = 0.1;

export const FOOT_FLEX_LIMIT = 0.6;

// Bones the pose system touches, parents first. Names are Mixamo's without the "mixamorig" prefix.
const CHAIN = [
  ['Hips', null], ['Spine', 'Hips'], ['Spine1', 'Spine'], ['Spine2', 'Spine1'], ['Neck', 'Spine2'], ['Head', 'Neck'],
  ...['Left', 'Right'].flatMap((s) => [
    [`${s}Shoulder`, 'Spine2'], [`${s}Arm`, `${s}Shoulder`], [`${s}ForeArm`, `${s}Arm`],
    [`${s}UpLeg`, 'Hips'], [`${s}Leg`, `${s}UpLeg`], [`${s}Foot`, `${s}Leg`],
  ]),
];

const euler = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
const DOWN = new THREE.Vector3(0, -1, 0);

class MixamoRig {
  constructor(asset, color) {
    this.clips = asset.clips;
    this.group = cloneSkinned(asset.scene);
    const scale = BODY.height / asset.height;
    this.group.scale.setScalar(scale);
    this.group.position.y = -asset.minY * scale;

    this.bones = {};
    this.group.traverse((node) => {
      if (node.isBone) this.bones[node.name.replace(/^mixamorig:?/, '')] = node;
      if (!node.isMesh) return;
      node.castShadow = true;
      node.receiveShadow = true;
      node.frustumCulled = false;
      node.material = node.material.clone();
      if (!asset.tinted) return;
      node.material.color.set(/joint/i.test(node.material.name) ? 0x20232b : color);
      node.material.roughness = 0.55;
    });
    const missing = CHAIN.map(([name]) => name).filter((name) => !this.bones[name]);
    if (missing.length) throw new Error(`character is missing Mixamo bones: ${missing.join(', ')}`);

    // Curl the fingers into fists (T-pose fingers point outwards along the arm).
    for (const [name, bone] of Object.entries(this.bones)) {
      const finger = /^(Left|Right)Hand(Thumb|Index|Middle|Ring|Pinky)[123]$/.exec(name);
      if (!finger) continue;
      const curl = (finger[2] === 'Thumb' ? 0.45 : 1.25) * (finger[1] === 'Left' ? -1 : 1);
      bone.quaternion.multiply(euler(0, 0, curl));
    }

    // Capture the T-pose in model space; poses are applied as rotations away from it.
    this.group.updateMatrixWorld(true);
    const worldQuat = (node) => node.getWorldQuaternion(new THREE.Quaternion());
    const worldPos = (name) => this.bones[name].getWorldPosition(new THREE.Vector3());
    this.rest = {};
    this.restLocal = {};
    for (const [name] of CHAIN) {
      this.rest[name] = worldQuat(this.bones[name]);
      this.restLocal[name] = this.bones[name].quaternion.clone();
    }
    const hipsParent = this.bones.Hips.parent;
    this.hipsParentQuat = worldQuat(hipsParent);
    this.toHipsParent = hipsParent.matrixWorld.clone().invert();
    this.hipsRest = worldPos('Hips');
    this.thigh = worldPos('LeftUpLeg').distanceTo(worldPos('LeftLeg'));
    this.shin = worldPos('LeftLeg').distanceTo(worldPos('LeftFoot'));
    this.ankle = worldPos('LeftFoot').y;
    this.hipDrop = this.hipsRest.y - worldPos('LeftUpLeg').y;
    // The pose system measures arm angles from "hanging at the side"; models rest in a T-pose
    // or an A-pose, so the turn that brings each arm down is read off the model itself.
    this.armDown = {};
    for (const side of ['Left', 'Right']) {
      const along = worldPos(`${side}ForeArm`).sub(worldPos(`${side}Arm`)).normalize();
      this.armDown[side] = new THREE.Quaternion().setFromUnitVectors(along, DOWN);
    }

    this.mixer = new THREE.AnimationMixer(this.group);
    this.clipName = null;
    this.action = null;
    this.restartSeen = false;
  }

  apply(p) {
    const spine = euler(p.spineX, p.spineY, 0);
    const none = new THREE.Quaternion();
    const delta = {
      Hips: none,
      Spine: none.clone().slerp(spine, 1 / 3),
      Spine1: none.clone().slerp(spine, 2 / 3),
      Spine2: spine,
      Head: spine.clone().multiply(euler(p.headX, -p.spineY * 0.8, 0)),
    };
    let reach = 0;
    for (const [side, s] of [['Left', 'L'], ['Right', 'R']]) {
      const upper = spine.clone().multiply(euler(p[`sh${s}x`], 0, p[`sh${s}z`]));
      delta[`${side}Arm`] = upper.clone().multiply(this.armDown[side]);
      delta[`${side}ForeArm`] = upper.multiply(euler(p[`el${s}`], 0, 0)).multiply(this.armDown[side]);
      const hip = p[`hip${s}`];
      const shin = hip + p[`kn${s}`];
      delta[`${side}UpLeg`] = euler(hip, 0, 0);
      delta[`${side}Leg`] = euler(shin, 0, 0);
      delta[`${side}Foot`] = euler(shin - Math.min(Math.max(shin, -FOOT_FLEX_LIMIT), FOOT_FLEX_LIMIT), 0, 0);
      reach = Math.max(reach, this.thigh * Math.cos(hip) + this.shin * Math.cos(shin));
    }

    const model = {};
    for (const [name, parent] of CHAIN) {
      const parentQuat = parent ? model[parent] : this.hipsParentQuat;
      model[name] = delta[name] ? delta[name].clone().multiply(this.rest[name]) : parentQuat.clone().multiply(this.restLocal[name]);
      this.bones[name].quaternion.copy(parentQuat).invert().multiply(model[name]);
    }
    // Keep the lower foot planted: the pelvis rides at whatever height the legs can reach.
    this.bones.Hips.position.set(this.hipsRest.x, reach + this.ankle + this.hipDrop, this.hipsRest.z).applyMatrix4(this.toHipsParent);
  }

  // Plays the supplied clip for this request, if there is one. Returns false when the
  // caller should fall back to apply().
  playClip(request, dt) {
    const clip = this.clips[request.name];
    if (!clip) {
      if (this.action) this.mixer.stopAllAction();
      this.action = null;
      this.clipName = null;
      return false;
    }
    const restart = Boolean(request.restart) && !this.restartSeen;
    this.restartSeen = Boolean(request.restart);
    if (this.clipName !== request.name || restart) {
      const next = this.mixer.clipAction(clip);
      next.reset();
      next.setLoop(request.once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
      next.clampWhenFinished = true;
      next.timeScale = request.seconds ? clip.duration / request.seconds : 1;
      if (this.action && this.action !== next) next.crossFadeFrom(this.action, CROSSFADE, false);
      next.play();
      this.action = next;
      this.clipName = request.name;
    }
    this.mixer.update(dt);
    return true;
  }
}

// Mixamo clips carry root motion; the server owns the fighter's position, so pin the hips horizontally.
function inPlace(clip) {
  clip.tracks = clip.tracks.filter((track) => !track.name.endsWith('.scale'));
  for (const track of clip.tracks) {
    if (!/Hips\.position$/.test(track.name)) continue;
    for (let i = 0; i < track.values.length; i += 3) {
      track.values[i] = track.values[0];
      track.values[i + 2] = track.values[2];
    }
  }
  return clip;
}

async function loadClips() {
  const names = await fetch('/animations').then((r) => r.json()).catch(() => []);
  const clips = {};
  await Promise.all(names.map(async (name) => {
    try {
      const fbx = await new FBXLoader().loadAsync(`${ANIMATION_DIR}/${encodeURIComponent(name)}.fbx`);
      const clip = fbx.animations.sort((a, b) => b.duration - a.duration)[0];
      if (clip) clips[name.toLowerCase()] = inPlace(clip);
    } catch (err) {
      console.warn(`动作文件 ${name}.fbx 加载失败：`, err);
    }
  }));
  return clips;
}

async function load(skin) {
  const [gltf, clips] = await Promise.all([new GLTFLoader().loadAsync(`${CHARACTER_DIR}/${skin.file}`), clipsReady]);
  // Wrapped so a model that faces the wrong way can be turned without touching its skeleton.
  const scene = new THREE.Group();
  scene.add(gltf.scene);
  if (skin.backwards) gltf.scene.rotation.y = Math.PI;
  const bounds = new THREE.Box3().setFromObject(scene);
  const asset = {
    scene, height: bounds.max.y - bounds.min.y, minY: bounds.min.y, tinted: Boolean(skin.tinted),
    // Supplied motion files are authored for the X Bot skeleton only.
    clips: skin.id === 'xbot' ? clips : {},
  };
  return { createRig: (color) => new MixamoRig(asset, color) };
}

const clipsReady = loadClips();
const loading = new Map();

// One download per skin, shared by every fighter wearing it.
export function loadSkin(id) {
  const skin = SKINS[id] ?? SKINS[DEFAULT_SKIN];
  if (!loading.has(skin.id)) loading.set(skin.id, load(skin));
  return loading.get(skin.id);
}
