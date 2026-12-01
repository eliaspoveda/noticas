// Short interface sounds, synthesized with the Web Audio API so the app ships no audio files.
// The choice is kept per device, like the week start: sound can suit a laptop and not a phone.
const key = 'noticas.sounds.v1';
const volume = 0.35;

let session = null;
let context = null;
let output = null;
let noiseBuffer = null;

export function soundsEnabled() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return value !== 'off';
}

/** Saves the choice and reports whether it was stored beyond this session. */
export function setSoundsEnabled(enabled) {
  session = enabled ? 'on' : 'off';
  try {
    window.localStorage.setItem(key, session);
    return true;
  } catch {
    return false;
  }
}

function audio() {
  if (!context) {
    const Context = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!Context) return null;
    // Safari only respects the iPhone's silent switch for page audio in an ambient session.
    try {
      const audioSession = /** @type {any} */ (navigator).audioSession;
      if (audioSession) audioSession.type = 'ambient';
    } catch { /* Older browsers have no audio session. */ }
    context = new Context();
    output = context.createGain();
    output.gain.value = volume;
    output.connect(context.destination);
  }
  // Browsers start audio suspended until a tap or key press; every sound here follows one.
  if (context.state !== 'running') context.resume().catch(() => {});
  return context;
}

function envelope(ac, start, peak, attack, length) {
  const gain = ac.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  gain.connect(output);
  return gain;
}

function tone(ac, { at = 0, type = 'sine', from, to = from, length, gain, attack = 0.004 }) {
  const start = ac.currentTime + at;
  const oscillator = ac.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, start);
  if (to !== from) oscillator.frequency.exponentialRampToValueAtTime(to, start + length);
  oscillator.connect(envelope(ac, start, gain, attack, length));
  oscillator.start(start);
  oscillator.stop(start + length + 0.02);
}

function whoosh(ac, { at = 0, from, to, length, gain, q = 1.2, attack = length * 0.3 }) {
  if (!noiseBuffer) {
    noiseBuffer = ac.createBuffer(1, Math.ceil(ac.sampleRate * 0.5), ac.sampleRate);
    const samples = noiseBuffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  const start = ac.currentTime + at;
  const source = ac.createBufferSource();
  source.buffer = noiseBuffer;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = q;
  filter.frequency.setValueAtTime(from, start);
  filter.frequency.exponentialRampToValueAtTime(to, start + length);
  source.connect(filter).connect(envelope(ac, start, gain, attack, length));
  source.start(start);
  source.stop(start + length + 0.02);
}

const sounds = {
  // A quick rising two-note tick.
  complete(ac) {
    tone(ac, { type: 'triangle', from: 1046, length: 0.06, gain: 0.5 });
    tone(ac, { type: 'triangle', at: 0.055, from: 1568, length: 0.12, gain: 0.45 });
  },
  // The same tick, softer and falling.
  reopen(ac) {
    tone(ac, { type: 'triangle', from: 784, to: 523, length: 0.09, gain: 0.3 });
  },
  add(ac) {
    tone(ac, { from: 420, to: 960, length: 0.07, gain: 0.55 });
  },
  delete(ac) {
    whoosh(ac, { from: 2400, to: 500, length: 0.18, gain: 0.5 });
  },
  // The deletion whoosh in reverse.
  undo(ac) {
    whoosh(ac, { from: 500, to: 2400, length: 0.16, gain: 0.45 });
  },
  // A crisp click: a short bright tick with a burst of noise for the edge.
  drop(ac) {
    tone(ac, { from: 1800, to: 1200, length: 0.025, gain: 0.35, attack: 0.001 });
    whoosh(ac, { from: 4000, to: 3000, length: 0.02, gain: 0.5, q: 1.5, attack: 0.001 });
  },
  // A list dropped on a category tab: a quick falling swoop, as the list flies into the tab.
  move(ac) {
    tone(ac, { from: 1200, to: 480, length: 0.13, gain: 0.4, attack: 0.006 });
  },
};

/** @param {keyof typeof sounds} name */
export function playSound(name) {
  if (document.visibilityState !== 'visible' || !soundsEnabled()) return;
  try {
    const ac = audio();
    if (ac) sounds[name](ac);
  } catch { /* Sound is never required for an interaction. */ }
}
