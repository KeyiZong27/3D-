import { BTN, MAX_PITCH } from '/shared/constants.js';

// What each rebindable action does: push along a movement axis, or hold a button bit.
const EFFECTS = {
  forward: { move: [1, 0] }, back: { move: [-1, 0] }, left: { move: [0, -1] }, right: { move: [0, 1] },
  sprint: { btn: BTN.SPRINT }, jump: { btn: BTN.JUMP }, crouch: { btn: BTN.CROUCH },
  melee: { btn: BTN.MELEE }, block: { btn: BTN.BLOCK },
  skill1: { btn: BTN.SKILL1 }, skill2: { btn: BTN.SKILL2 }, heal: { btn: BTN.HEAL },
};
export const ACTIONS = Object.keys(EFFECTS);
// A binding is a KeyboardEvent.code, or Mouse<button> for a mouse button.
// Crouch defaults to C rather than Ctrl: Ctrl+W would close the tab mid-fight.
export const DEFAULT_BINDINGS = {
  forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD', sprint: 'ShiftLeft', jump: 'Space', crouch: 'KeyC',
  melee: 'Mouse0', block: 'Mouse2', skill1: 'KeyQ', skill2: 'KeyE', heal: 'KeyR',
};
// Arrow keys turn the view, for trackpads or when the browser refuses pointer lock.
const TURN_KEYS = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
// Never bindable: Escape releases the mouse, the arrows are taken, and H toggles the hitbox view.
export const RESERVED = new Set(['Escape', 'KeyH', ...Object.keys(TURN_KEYS)]);
// Two presses of the sprint key within this window trigger a dash.
const DOUBLE_TAP_MS = 300;
const MOUSE_SENSITIVITY = 0.0024;
const KEY_TURN_RATE = 2.2;

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    // Actions currently held, and arrow keys currently held.
    this.held = new Set();
    this.turning = new Set();
    // Buttons pressed since the last sample, so a tap shorter than one frame still registers.
    this.latched = 0;
    this.lastSprint = -Infinity;
    this.yaw = 0;
    this.pitch = 0;
    this.enabled = false;
    // Multiplier from the settings screen.
    this.sensitivity = 1;
    this.setBindings({});
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.release());
    canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      // A refused lock is not an error: the HUD already says the mouse is free.
      if (document.pointerLockElement !== canvas) Promise.resolve(canvas.requestPointerLock?.()).catch(() => {});
      this.press(`Mouse${e.button}`, true);
    });
    window.addEventListener('mouseup', (e) => this.press(`Mouse${e.button}`, false));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('mousemove', (e) => {
      if (!this.enabled || document.pointerLockElement !== canvas) return;
      const scale = MOUSE_SENSITIVITY * this.sensitivity;
      this.turn(-e.movementX * scale, -e.movementY * scale);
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
    this.held.clear();
    this.turning.clear();
    this.latched = 0;
  }

  // Takes saved bindings, keeping only known actions on bindable inputs, one action per input;
  // anything missing or clashing falls back to its default, or stays unbound if that is taken too.
  setBindings(saved) {
    this.bindings = {};
    const taken = new Set();
    const usable = (code) => typeof code === 'string' && code !== '' && !RESERVED.has(code) && !taken.has(code);
    for (const action of ACTIONS) {
      const code = saved?.[action];
      if (!usable(code)) continue;
      this.bindings[action] = code;
      taken.add(code);
    }
    for (const action of ACTIONS) {
      if (action in this.bindings) continue;
      this.bindings[action] = usable(DEFAULT_BINDINGS[action]) ? DEFAULT_BINDINGS[action] : '';
      taken.add(this.bindings[action]);
    }
    this.index();
  }

  // Puts `action` on `code`. Whatever was on that input before takes over the action's old one.
  rebind(action, code) {
    if (RESERVED.has(code)) return;
    const previous = this.actionOf.get(code);
    if (previous && previous !== action) this.bindings[previous] = this.bindings[action];
    this.bindings[action] = code;
    this.index();
  }

  index() {
    this.actionOf = new Map(ACTIONS.filter((action) => this.bindings[action]).map((action) => [this.bindings[action], action]));
    this.release();
  }

  turn(yaw, pitch) {
    this.yaw += yaw;
    this.pitch = Math.min(Math.max(this.pitch + pitch, -MAX_PITCH), MAX_PITCH);
  }

  onKey(e, down) {
    if (!this.enabled) return;
    if (e.code in TURN_KEYS) {
      e.preventDefault();
      if (down) this.turning.add(e.code);
      else this.turning.delete(e.code);
    } else if (this.press(e.code, down, e.repeat)) {
      e.preventDefault();
    }
  }

  // Key or mouse button going down or up. Returns whether it is bound to anything.
  press(code, down, repeat = false) {
    const action = this.actionOf.get(code);
    if (!action) return false;
    if (!down) {
      this.held.delete(action);
      return true;
    }
    if (!this.enabled || repeat) return true;
    this.held.add(action);
    this.latched |= EFFECTS[action].btn ?? 0;
    if (action === 'sprint') {
      const now = performance.now();
      if (now - this.lastSprint < DOUBLE_TAP_MS) this.latched |= BTN.DASH;
      this.lastSprint = now;
    }
    return true;
  }

  sample(dt) {
    let f = 0;
    let s = 0;
    let btn = this.enabled ? this.latched : 0;
    this.latched = 0;
    for (const action of this.held) {
      const { move, btn: bit } = EFFECTS[action];
      if (move) {
        f += move[0];
        s += move[1];
      } else {
        btn |= bit;
      }
    }
    for (const code of this.turning) this.turn(TURN_KEYS[code][0] * KEY_TURN_RATE * dt, TURN_KEYS[code][1] * KEY_TURN_RATE * dt);
    return { f, s, yaw: Math.round(this.yaw * 1000) / 1000, pitch: Math.round(this.pitch * 1000) / 1000, btn };
  }
}
