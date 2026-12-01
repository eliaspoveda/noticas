// Short interface sounds, synthesized with the Web Audio API so the app ships no audio files.
// The choice is kept per device, like the week start: sound can suit a laptop and not a phone.
const key = 'noticas.sounds.v1';
const volume = 0.35;
// The moment a completing task's box springs back from its press, when its tick, ripple and sparks start.
// Keep in step with --check-release in styles.css.
const CHECK_RELEASE = 0.034;
// The time a CSS animation frame takes to reach the screen: about two frames.
const VISUAL_LAG = 0.033;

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

/**
 * Wakes the audio as a press begins, so the sound for the click that follows starts on time
 * instead of waiting for the audio device to resume.
 */
export function primeSounds() {
  const wake = () => {
    if (context?.state === 'running' || !soundsEnabled()) return;
    try { audio(); } catch { /* Sound is never required for an interaction. */ }
  };
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, wake, { capture: true, passive: true });
}

// Where audio reaches the speakers later than a frame reaches the screen (often on Android),
// later notes start that much earlier so they still land with the animation.
function startTime(ac, at) {
  if (!at) return ac.currentTime;
  const audioLag = ac.outputLatency || ac.baseLatency || 0;
  return ac.currentTime + Math.max(0, at - Math.max(0, audioLag - VISUAL_LAG));
}

function envelope(ac, start, peak, attack, length) {
  const gain = ac.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  gain.connect(output);
  return gain;
}

function tone(ac, { at = 0, type = 'sine', from, to = from, length, glide = length, gain, attack = 0.004 }) {
  const start = startTime(ac, at);
  const oscillator = ac.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, start);
  if (to !== from) oscillator.frequency.exponentialRampToValueAtTime(to, start + glide);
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
  const start = startTime(ac, at);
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
  // A soft tap as the box presses in, then a bright ring as it springs back and the tick draws,
  // with a faint shimmer for the sparks. The ring fades with the ripple.
  complete(ac) {
    tone(ac, { type: 'triangle', from: 1046, length: 0.04, gain: 0.25 });
    tone(ac, { type: 'triangle', at: CHECK_RELEASE, from: 1568, length: 0.26, gain: 0.45, attack: 0.003 });
    tone(ac, { at: CHECK_RELEASE, from: 3136, length: 0.12, gain: 0.08, attack: 0.003 });
  },
  // A falling glide that lasts as long as the tick takes to undraw, ending as the box settles.
  reopen(ac) {
    tone(ac, { type: 'triangle', from: 784, to: 392, glide: 0.2, length: 0.26, gain: 0.3, attack: 0.008 });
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
