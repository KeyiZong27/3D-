import { BODY, stanceOf } from './characters.js';
import { CONFIG } from './config.js';
import { raycast, blocked } from './world.js';

// Over-the-shoulder camera, shared by the client (to draw) and the server (to resolve the
// crosshair). The crosshair picks the aim point; the fighter's eye decides what is visible.
export const CAMERA = { back: 3.6, side: 0.55, up: 1.55 };
// Longer than any stage is across, so the crosshair reaches everything in view.
export const AIM_RANGE = 100;

export function aimDir(yaw, pitch) {
  const c = Math.cos(pitch);
  return { x: Math.sin(yaw) * c, y: Math.sin(pitch), z: Math.cos(yaw) * c };
}

export function eyeOf(p) {
  return { x: p.x, y: p.y + BODY.eye * stanceOf(p), z: p.z };
}

export function chestOf(p) {
  return { x: p.x, y: p.y + BODY.chest * stanceOf(p), z: p.z };
}

// The camera drops with a crouch, so what the crosshair shows stays what the eye can see.
export function cameraRay(p, yaw = p.yaw, pitch = p.pitch) {
  const dir = aimDir(yaw, pitch);
  const origin = {
    x: p.x - Math.cos(yaw) * CAMERA.side - dir.x * CAMERA.back,
    y: p.y + CAMERA.up * stanceOf(p) - dir.y * CAMERA.back,
    z: p.z + Math.sin(yaw) * CAMERA.side - dir.z * CAMERA.back,
  };
  return { origin, dir };
}

// Yaw/pitch that put the crosshair of a fighter standing at `p` on `point`.
export function aimAt(p, point) {
  let from = eyeOf(p);
  let yaw = 0;
  let pitch = 0;
  for (let i = 0; i < 4; i++) {
    const dx = point.x - from.x;
    const dy = point.y - from.y;
    const dz = point.z - from.z;
    yaw = Math.atan2(dx, dz);
    pitch = Math.atan2(dy, Math.hypot(dx, dz));
    from = cameraRay(p, yaw, pitch).origin;
  }
  return { yaw, pitch };
}

// Where a magnet ball thrown by `p` would go. Balls stick to the ground or wall under the
// crosshair, never to fighters; with no surface in reach they hang at full range instead.
// `hit` is the surface (null when floating); `clear` is false when the eye cannot see the spot.
export function magnetSpot(world, p, yaw = p.yaw, pitch = p.pitch) {
  const cfg = CONFIG.magnet;
  const r = cfg.ballRadius;
  const { origin, dir } = cameraRay(p, yaw, pitch);
  const hit = raycast(world, origin, dir, AIM_RANGE, { minDist: CAMERA.back });
  const eye = eyeOf(p);
  let spot = { x: hit.x + hit.nx * r, y: hit.y + hit.ny * r, z: hit.z + hit.nz * r };
  const stuck = hit.type !== 'none' && Math.hypot(spot.x - eye.x, spot.y - eye.y, spot.z - eye.z) <= cfg.range;
  if (!stuck) {
    const t = Math.min(CAMERA.back + cfg.range, hit.dist - r);
    spot = { x: origin.x + dir.x * t, y: Math.max(r, origin.y + dir.y * t), z: origin.z + dir.z * t };
  }
  return { ...spot, hit: stuck ? hit : null, clear: !blocked(world, eye, spot) };
}
