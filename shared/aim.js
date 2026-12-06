import { BODY } from './characters.js';

// Over-the-shoulder camera, shared by the client (to draw) and the server (to resolve the
// crosshair). The crosshair picks the aim point; the fighter's eye decides what is visible.
export const CAMERA = { back: 3.6, side: 0.55, up: 1.55 };

export function aimDir(yaw, pitch) {
  const c = Math.cos(pitch);
  return { x: Math.sin(yaw) * c, y: Math.sin(pitch), z: Math.cos(yaw) * c };
}

export function eyeOf(p) {
  return { x: p.x, y: p.y + BODY.eye, z: p.z };
}

export function chestOf(p) {
  return { x: p.x, y: p.y + BODY.chest, z: p.z };
}

export function cameraRay(p, yaw = p.yaw, pitch = p.pitch) {
  const dir = aimDir(yaw, pitch);
  const origin = {
    x: p.x - Math.cos(yaw) * CAMERA.side - dir.x * CAMERA.back,
    y: p.y + CAMERA.up - dir.y * CAMERA.back,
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
