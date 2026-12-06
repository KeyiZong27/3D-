import { BTN, MAX_PITCH } from '/shared/constants.js';

const KEY_BUTTONS = { Space: BTN.JUMP, KeyQ: BTN.SKILL1, KeyE: BTN.SKILL2, KeyR: BTN.HEAL, KeyJ: BTN.MELEE, KeyK: BTN.BLOCK };
const MOUSE_BUTTONS = { 0: BTN.MELEE, 2: BTN.BLOCK };
const MOVE_KEYS = { KeyW: [1, 0], KeyS: [-1, 0], KeyA: [0, -1], KeyD: [0, 1] };
// Arrow keys turn the view too, for trackpads or when the browser refuses pointer lock.
const TURN_KEYS = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
const SPRINT_KEYS = new Set(['ShiftLeft', 'ShiftRight']);
// Two Shift presses within this window trigger a dash.
const DOUBLE_TAP_MS = 300;
const MOUSE_SENSITIVITY = 0.0024;
const KEY_TURN_RATE = 2.2;

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.mouse = 0;
    // Buttons pressed since the last sample, so a tap shorter than one frame still registers.
    this.latched = 0;
    this.sprint = false;
    this.lastShift = -Infinity;
    this.yaw = 0;
    this.pitch = 0;
    this.enabled = false;
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.release());
    canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
      this.mouse |= MOUSE_BUTTONS[e.button] ?? 0;
      this.latched |= MOUSE_BUTTONS[e.button] ?? 0;
    });
    window.addEventListener('mouseup', (e) => { this.mouse &= ~(MOUSE_BUTTONS[e.button] ?? 0); });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('mousemove', (e) => {
      if (!this.enabled || document.pointerLockElement !== canvas) return;
      this.turn(-e.movementX * MOUSE_SENSITIVITY, -e.movementY * MOUSE_SENSITIVITY);
    });
  }

  enable(yaw) {
    this.enabled = true;
    this.yaw = yaw;
    this.pitch = 0;
    this.release();
  }

  disable() {
    this.enabled = false;
    this.release();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  release() {
    this.keys.clear();
    this.mouse = 0;
    this.latched = 0;
    this.sprint = false;
  }

  turn(yaw, pitch) {
    this.yaw += yaw;
    this.pitch = Math.min(Math.max(this.pitch + pitch, -MAX_PITCH), MAX_PITCH);
  }

  onKey(e, down) {
    if (!this.enabled) return;
    if (SPRINT_KEYS.has(e.code)) {
      e.preventDefault();
      if (down && !e.repeat) {
        const now = performance.now();
        if (now - this.lastShift < DOUBLE_TAP_MS) this.latched |= BTN.DASH;
        this.lastShift = now;
      }
      this.sprint = down;
      return;
    }
    if (!(e.code in KEY_BUTTONS || e.code in MOVE_KEYS || e.code in TURN_KEYS)) return;
    e.preventDefault();
    if (down) {
      this.keys.add(e.code);
      this.latched |= KEY_BUTTONS[e.code] ?? 0;
    } else {
      this.keys.delete(e.code);
    }
  }

  sample(dt) {
    let f = 0;
    let s = 0;
    let btn = this.enabled ? this.mouse | this.latched | (this.sprint ? BTN.SPRINT : 0) : 0;
    this.latched = 0;
    for (const code of this.keys) {
      if (code in MOVE_KEYS) {
        f += MOVE_KEYS[code][0];
        s += MOVE_KEYS[code][1];
      } else if (code in TURN_KEYS) {
        this.turn(TURN_KEYS[code][0] * KEY_TURN_RATE * dt, TURN_KEYS[code][1] * KEY_TURN_RATE * dt);
      } else {
        btn |= KEY_BUTTONS[code];
      }
    }
    return { f, s, yaw: Math.round(this.yaw * 1000) / 1000, pitch: Math.round(this.pitch * 1000) / 1000, btn };
  }
}
