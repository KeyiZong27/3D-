// Tiny synthesized cues so every readable action also has a sound, with no audio assets.
let ctx = null;
let volume = 1;

export function setVolume(value) {
  volume = value;
}

export function unlockAudio() {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
}

function tone({ type = 'sine', from, to = from, time = 0.15, gain = 0.12, delay = 0 }) {
  if (!ctx || ctx.state !== 'running' || volume <= 0) return;
  const start = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), start + time);
  amp.gain.setValueAtTime(gain * volume, start);
  amp.gain.exponentialRampToValueAtTime(0.0005, start + time);
  osc.connect(amp).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + time + 0.02);
}

const CUES = {
  hit: () => tone({ type: 'square', from: 180, to: 70, time: 0.12 }),
  block: () => tone({ type: 'triangle', from: 900, to: 500, time: 0.09 }),
  parry: () => tone({ type: 'triangle', from: 1500, to: 1900, time: 0.12 }),
  guardBreak: () => { tone({ type: 'sawtooth', from: 500, to: 90, time: 0.35, gain: 0.16 }); tone({ type: 'square', from: 120, to: 50, time: 0.3, delay: 0.05 }); },
  bolt: () => tone({ type: 'sawtooth', from: 700, to: 1400, time: 0.08, gain: 0.06 }),
  boltHit: () => tone({ type: 'square', from: 300, to: 120, time: 0.06, gain: 0.05 }),
  magnet: () => tone({ type: 'sine', from: 300, to: 520, time: 0.14 }),
  converge: () => tone({ type: 'sine', from: 400, to: 1600, time: 0.4, gain: 0.1 }),
  explode: () => { tone({ type: 'sawtooth', from: 160, to: 30, time: 0.5, gain: 0.22 }); tone({ type: 'square', from: 90, to: 25, time: 0.6, gain: 0.15 }); },
  fizzle: () => tone({ type: 'sine', from: 500, to: 120, time: 0.3, gain: 0.07 }),
  magnetBreak: () => tone({ type: 'square', from: 800, to: 200, time: 0.1, gain: 0.08 }),
  magnetHit: () => tone({ type: 'triangle', from: 1100, to: 700, time: 0.07, gain: 0.07 }),
  mark: () => { tone({ from: 1200, time: 0.08 }); tone({ from: 1200, time: 0.08, delay: 0.12 }); },
  swap: () => tone({ type: 'sine', from: 1400, to: 300, time: 0.2, gain: 0.14 }),
  swapCancel: () => tone({ type: 'triangle', from: 300, to: 200, time: 0.18, gain: 0.08 }),
  siphon: () => tone({ type: 'sine', from: 240, to: 180, time: 0.5, gain: 0.08 }),
  heal: () => tone({ type: 'sine', from: 520, to: 780, time: 0.35, gain: 0.07 }),
  dash: () => tone({ type: 'sawtooth', from: 900, to: 200, time: 0.14, gain: 0.07 }),
  death: () => tone({ type: 'sawtooth', from: 300, to: 40, time: 0.9, gain: 0.18 }),
  overtime: () => { tone({ type: 'square', from: 660, time: 0.18, gain: 0.1 }); tone({ type: 'square', from: 880, time: 0.3, gain: 0.1, delay: 0.22 }); },
  collapse: () => { tone({ type: 'sawtooth', from: 110, to: 24, time: 1.4, gain: 0.26 }); tone({ type: 'square', from: 70, to: 22, time: 1.1, gain: 0.18, delay: 0.15 }); tone({ type: 'sawtooth', from: 200, to: 40, time: 0.5, gain: 0.12, delay: 0.5 }); },
};

export function play(name) {
  CUES[name]?.();
}
