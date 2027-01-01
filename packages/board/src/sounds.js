import { ease } from './motion.js';

// Short interface sounds, synthesized with the Web Audio API so the app ships no audio files.
// The choice is kept per device, like the week start: sound can suit a laptop and not a phone. Sound stays off by
// default until the person turns it on in Settings.
const key = 'noticas.sounds.v1';
const volume = 0.35;
// The Android app lowers this (window.noticasSoundLevel, from 0 to 1) when media volume is turned up past its
// ceiling, so the sounds never get louder than they are there, even at full volume.
const soundLevel = () => {
  const level = Number(/** @type {Window & { noticasSoundLevel?: number }} */ (window).noticasSoundLevel);
  return level > 0 && level < 1 ? level : 1;
};
// The moment a completing task's box springs back from its press, when its tick, ripple and sparks start.
// Keep in step with --check-release in styles.css.
const CHECK_RELEASE = 0.034;
// When the last open task in a list is done, a rising run of notes, one every CLEARED_STEP from the release,
// keeps pace with the light crossing the list; the last note lands as the list's edge glows.
// Keep in step with the .list-cleared animations in styles.css.
const CLEARED_NOTES = [1046, 1318, 1568, 2093];
const CLEARED_STEP = 0.07;
// The tick comes first, then the celebration: it starts once the last tick's ripple has faded (--check-release + 400ms
// in styles.css), and the ticked rows stay in place until its glow has faded (244ms + 700ms, .list-cleared).
export const CLEARED_PAUSE = 450;
export const CLEARED_LENGTH = 944;
// Tasks completed in quick succession ring one step higher each, up a pentatonic scale from the usual ring,
// so rings that overlap still sound well together. A completion within STREAK_MS of the last one carries the run on;
// past the top note it holds there. Reopening, undoing or clearing a list ends the run.
const STREAK_NOTES = [1568, 1760, 2093, 2349, 2637, 3136];
const STREAK_MS = 1200;
// A new theme is revealed by a circle growing from the option picked, over THEME_REVEAL_MS on the --ease curve.
// Keep in step with .theme-revealing in styles.css.
const THEME_REVEAL_MS = 550;
// An invite to a shared list or category slides in over SHARE_INVITE_DELAY_MS (--duration-slow in styles.css), then
// rings two warm notes SHARE_INVITE_STEP apart while the banner pulses twice over SHARE_INVITE_PULSE_MS.
// Keep in step with #share-invite.banner-pulsing::after in styles.css; a test checks it.
export const SHARE_INVITE_DELAY_MS = 260;
export const SHARE_INVITE_STEP_MS = 140;
export const SHARE_INVITE_PULSE_MS = 800;
// The time a CSS animation frame takes to reach the screen: about two frames.
const VISUAL_LAG = 0.033;

/** @type {string | null} */
let session = null;
/** @type {AudioContext | null} */
let context = null;
/** @type {GainNode | null} */
let output = null;
/** @type {AudioBuffer | null} */
let noiseBuffer = null;
// After this long without a press or a sound the audio device is released, which saves battery on phones, and it is
// released at once when the page is hidden. The next press wakes it again before its sound plays. Waking takes a
// moment on a phone, longer with Bluetooth headphones, and the first sound after it starts late or, if short, is lost,
// so the audio stays awake through the pauses between taps of ordinary use instead of only a few seconds.
const IDLE_MS = 60000;
let idleTimer = 0;
// Seconds every sound starts ahead of the audio clock. A note timed for the clock's own moment is already past
// if the clock is a little behind, and a click that reaches full volume in a millisecond loses its crisp start;
// this short a wait can't be heard.
const LEAD = 0.01;
// Seconds every note of the sound being played waits, to start with an animation that begins later.
let soundDelay = 0;
let streakStep = -1;
let streakAt = -Infinity;

// The ring for this completion: the next note up while a run is going, else the first.
function streakNote() {
  const now = performance.now() + soundDelay * 1000;
  streakStep = now - streakAt < STREAK_MS ? Math.min(streakStep + 1, STREAK_NOTES.length - 1) : 0;
  streakAt = now;
  return STREAK_NOTES[streakStep];
}

function endStreak() {
  streakStep = -1;
  streakAt = -Infinity;
}

export function soundsEnabled() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return value === 'on';
}

/**
 * Saves the choice and reports whether it was stored beyond this session.
 * @param {boolean} enabled
 */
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
    const Context = window.AudioContext || /** @type {Window & { webkitAudioContext?: typeof AudioContext }} */ (window).webkitAudioContext;
    if (!Context) return null;
    // Safari only respects the iPhone's silent switch for page audio in an ambient session.
    try {
      const audioSession = /** @type {Navigator & { audioSession?: { type: string } }} */ (navigator).audioSession;
      if (audioSession) audioSession.type = 'ambient';
    } catch { /* Older browsers have no audio session. */ }
    context = new Context();
    output = context.createGain();
    output.connect(context.destination);
    const created = context;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return;
      clearTimeout(idleTimer);
      if (created.state === 'running') created.suspend().catch(() => {});
    });
  }
  const ac = context;
  /** @type {GainNode} */ (output).gain.value = volume * soundLevel();
  // Browsers start audio suspended until a tap or key press; every sound here follows one.
  if (ac.state !== 'running') ac.resume().catch(() => {});
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (ac.state === 'running') ac.suspend().catch(() => {});
  }, IDLE_MS);
  return ac;
}

/**
 * Wakes the audio as a press begins, so the sound for the click that follows starts on time
 * instead of waiting for the audio device to resume.
 */
export function primeSounds() {
  // Also keeps running audio awake, so it isn't released between a press and its sound.
  const wake = () => {
    if (!soundsEnabled()) return;
    try { audio(); } catch { /* Sound is never required for an interaction. */ }
  };
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, wake, { capture: true, passive: true });
  // A drag can last longer than IDLE_MS with no press, and its drop sound plays when it lands: moving while
  // pressed keeps the audio awake, checked at most once a second.
  let lastMove = 0;
  window.addEventListener('pointermove', event => {
    if (!event.buttons || event.timeStamp - lastMove < 1000) return;
    lastMove = event.timeStamp;
    wake();
  }, { capture: true, passive: true });
}

// Where audio reaches the speakers later than a frame reaches the screen (often on Android),
// later notes start that much earlier so they still land with the animation.
/**
 * @param {AudioContext} ac
 * @param {number} at
 */
function startTime(ac, at) {
  at += soundDelay;
  if (!at) return ac.currentTime + LEAD;
  const audioLag = ac.outputLatency || ac.baseLatency || 0;
  return ac.currentTime + LEAD + Math.max(0, at - Math.max(0, audioLag - VISUAL_LAG));
}

/**
 * @param {AudioContext} ac
 * @param {number} start
 * @param {number} peak
 * @param {number} attack
 * @param {number} length
 * @param {AudioNode | null} [destination]
 */
function envelope(ac, start, peak, attack, length, destination = output) {
  const gain = ac.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  gain.connect(/** @type {AudioNode} */ (destination));
  return gain;
}

/**
 * @param {AudioContext} ac
 * @param {{ at?: number, type?: OscillatorType, from: number, to?: number, length: number, glide?: number, gain: number, attack?: number, destination?: AudioNode | null }} options
 */
function tone(ac, { at = 0, type = 'sine', from, to = from, length, glide = length, gain, attack = 0.004, destination = output }) {
  const start = startTime(ac, at);
  const oscillator = ac.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, start);
  if (to !== from) oscillator.frequency.exponentialRampToValueAtTime(to, start + glide);
  oscillator.connect(envelope(ac, start, gain, attack, length, destination));
  oscillator.start(start);
  oscillator.stop(start + length + 0.02);
}

/** @param {AudioContext} ac */
function noise(ac) {
  if (!noiseBuffer) {
    const buffer = ac.createBuffer(1, Math.ceil(ac.sampleRate * 0.5), ac.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    noiseBuffer = buffer;
  }
  return noiseBuffer;
}

/**
 * @param {AudioContext} ac
 * @param {{ at?: number, from: number, to: number, length: number, gain: number, q?: number, attack?: number }} options
 */
function whoosh(ac, { at = 0, from, to, length, gain, q = 1.2, attack = length * 0.3 }) {
  const start = startTime(ac, at);
  const source = ac.createBufferSource();
  source.buffer = noise(ac);
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = q;
  filter.frequency.setValueAtTime(from, start);
  filter.frequency.exponentialRampToValueAtTime(to, start + length);
  source.connect(filter).connect(envelope(ac, start, gain, attack, length));
  source.start(start);
  source.stop(start + length + 0.02);
}

// Where a cubic-bezier(x1,y1,x2,y2) timing curve stands at each of `count` even steps in time: how far along it is and
// how fast it is moving there, as a browser eases a CSS animation.
/**
 * @param {string} curve
 * @param {number} count
 */
function bezierSteps(curve, count) {
  const [x1, y1, x2, y2] = (curve.match(/[\d.]+/g) ?? []).map(Number);
  /** @param {number} a @param {number} b @param {number} s */
  const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  /** @param {number} a @param {number} b @param {number} s */
  const slope = (a, b, s) => 3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
  return Array.from({ length: count }, (_, index) => {
    const time = index / (count - 1);
    // The curve's x rises steadily, so halving finds the point at this time.
    let low = 0;
    let high = 1;
    for (let step = 0; step < 30; step++) {
      const middle = (low + high) / 2;
      if (at(x1, x2, middle) < time) low = middle;
      else high = middle;
    }
    const s = (low + high) / 2;
    const dx = slope(x1, x2, s);
    return { progress: at(y1, y2, s), speed: dx > 1e-6 ? slope(y1, y2, s) / dx : 0 };
  });
}

// A brush of air that lasts as long as a CSS animation on `curve` and moves with it: its pitch glides from `from` to
// `to` as far along as the animation is, and it is loudest where the animation moves fastest. Returns a function that
// fades it out at once, for an animation cut short.
/**
 * @param {AudioContext} ac
 * @param {{ curve: string, length: number, from: number, to: number, gain: number, q: number }} options
 */
function sweep(ac, { curve, length, from, to, gain, q }) {
  const steps = bezierSteps(curve, 64);
  const fastest = Math.max(...steps.map(step => step.speed));
  const start = startTime(ac, 0);
  const source = ac.createBufferSource();
  source.buffer = noise(ac);
  source.loop = true;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = q;
  filter.frequency.setValueCurveAtTime(Float32Array.from(steps, ({ progress }) => from * (to / from) ** progress),
    start, length);
  const level = ac.createGain();
  level.gain.setValueCurveAtTime(Float32Array.from(steps, ({ speed }) => gain * speed / fastest), start, length);
  const fade = ac.createGain();
  source.connect(filter).connect(level).connect(fade).connect(/** @type {GainNode} */ (output));
  source.start(start);
  source.stop(start + length + 0.02);
  return () => {
    const now = ac.currentTime;
    fade.gain.setTargetAtTime(0, now, 0.012);
    source.stop(Math.max(now, start) + 0.08);
  };
}

/** @param {AudioContext} ac */
function tap(ac) {
  tone(ac, { type: 'triangle', from: 1046, length: 0.04, gain: 0.25 });
}

/** @typedef {keyof typeof sounds} SoundName */
/** @satisfies {Record<string, (ac: AudioContext, detail?: string) => void | (() => void)>} */
const sounds = {
  // A soft tap as the box presses in, then a bright ring as it springs back and the tick draws,
  // with a faint shimmer for the sparks. The ring fades with the ripple.
  complete(ac) {
    tap(ac);
    sounds.chime(ac);
  },
  // The ring alone, for a subtask ticked in turn after its parent, with no press of its own.
  // Each step up is a little quieter, so a long run doesn't turn shrill.
  chime(ac) {
    const hz = streakNote();
    const softer = 1 - streakStep * 0.06;
    tone(ac, { type: 'triangle', at: CHECK_RELEASE, from: hz, length: 0.26, gain: 0.45 * softer, attack: 0.003 });
    tone(ac, { at: CHECK_RELEASE, from: hz * 2, length: 0.12, gain: 0.08 * softer * softer, attack: 0.003 });
  },
  // A task dropped into Completed clears its list: a tap, then the rising run below at once, as there is no tick.
  cleared(ac) {
    tap(ac);
    sounds.clearedRun(ac);
  },
  // The last open task in a list is done: a rising C–E–G–C run, CLEARED_PAUSE after its ring, with the light across
  // the list. It ends any run of rings: its notes share their key, so after the climb it lands as the resolution.
  clearedRun(ac) {
    endStreak();
    CLEARED_NOTES.forEach((hz, index) => {
      const last = index === CLEARED_NOTES.length - 1;
      tone(ac, { type: 'triangle', at: CHECK_RELEASE + index * CLEARED_STEP, from: hz,
        length: last ? 0.5 : 0.12, gain: last ? 0.42 : 0.32, attack: 0.003 });
    });
    tone(ac, { at: CHECK_RELEASE + (CLEARED_NOTES.length - 1) * CLEARED_STEP, from: 4186, length: 0.3, gain: 0.06, attack: 0.003 });
  },
  // A falling glide that lasts as long as the tick takes to undraw, ending as the box settles.
  reopen(ac) {
    endStreak();
    tone(ac, { type: 'triangle', from: 784, to: 392, glide: 0.2, length: 0.26, gain: 0.3, attack: 0.008 });
  },
  // Add task or Add note tapped: a quick round bubble pop, flicking up in its first 25ms, with a soft edge of air.
  // Short and light, as tasks are often added several in a row.
  addOpen(ac) {
    tone(ac, { from: 520, to: 1100, glide: 0.025, length: 0.075, gain: 0.5, attack: 0.002 });
    tone(ac, { from: 1040, to: 2200, glide: 0.025, length: 0.035, gain: 0.08, attack: 0.002 });
    whoosh(ac, { from: 3000, to: 2400, length: 0.015, gain: 0.12, q: 1.4, attack: 0.001 });
  },
  // A task or note saved: a smooth rising pop.
  add(ac) {
    tone(ac, { from: 420, to: 960, length: 0.07, gain: 0.55 });
  },
  // A deleted task: a falling whoosh as the row is swiped away. Like the row's ease-out slide it is loudest
  // at the start, then fades with the row over the same 220ms (taskDeleteFade in board-motion.js).
  delete(ac) {
    whoosh(ac, { from: 2600, to: 600, length: 0.22, gain: 0.5, attack: 0.02 });
  },
  // The deletion whoosh in reverse.
  undo(ac) {
    endStreak();
    whoosh(ac, { from: 500, to: 2400, length: 0.16, gain: 0.45 });
  },
  // A crisp click: a short bright tick with a burst of noise for the edge.
  drop(ac) {
    tone(ac, { from: 1800, to: 1200, length: 0.025, gain: 0.35, attack: 0.001 });
    whoosh(ac, { from: 4000, to: 3000, length: 0.02, gain: 0.5, q: 1.5, attack: 0.001 });
  },
  // A list set down in its new place: a soft, low knock with a short brush of air, heavier and rounder than
  // a task's click, as for a bigger card laid flat.
  listDrop(ac) {
    tone(ac, { from: 340, to: 210, glide: 0.05, length: 0.08, gain: 0.55, attack: 0.002 });
    tone(ac, { from: 680, to: 420, glide: 0.04, length: 0.04, gain: 0.12, attack: 0.002 });
    whoosh(ac, { from: 1400, to: 700, length: 0.05, gain: 0.3, q: 0.9, attack: 0.002 });
  },
  // A new list: a round, rising pop with an octave above it, settling as the list finishes growing in.
  listAdd(ac) {
    tone(ac, { from: 260, to: 620, glide: 0.12, length: 0.18, gain: 0.5, attack: 0.005 });
    tone(ac, { from: 520, to: 1240, glide: 0.12, length: 0.14, gain: 0.14, attack: 0.005 });
  },
  // A deleted list: a fuller mid-low falling whoosh with a gentle low settle over ~190ms, scaled up from a task's
  // swipe without any musical pitch glide.
  listDelete(ac) {
    whoosh(ac, { from: 1800, to: 380, length: 0.19, gain: 0.46, q: 0.95, attack: 0.02 });
    whoosh(ac, { from: 900, to: 220, length: 0.18, gain: 0.24, q: 0.8, attack: 0.03 });
    tone(ac, { at: 0.14, from: 220, to: 150, glide: 0.035, length: 0.05, gain: 0.22, attack: 0.004 });
  },
  // A new category: the list's rising pop as a chord, with a fifth and an octave, for a larger space opening.
  categoryAdd(ac) {
    tone(ac, { from: 196, to: 466, glide: 0.14, length: 0.24, gain: 0.45, attack: 0.005 });
    tone(ac, { from: 294, to: 698, glide: 0.14, length: 0.22, gain: 0.22, attack: 0.005 });
    tone(ac, { from: 392, to: 932, glide: 0.14, length: 0.16, gain: 0.1, attack: 0.005 });
  },
  // A deleted category: a deeper, warmer falling whoosh with a soft low resonant settle over ~220ms, while the other
  // tabs close the gap.
  categoryDelete(ac) {
    whoosh(ac, { from: 1300, to: 260, length: 0.22, gain: 0.48, q: 0.85, attack: 0.025 });
    whoosh(ac, { from: 650, to: 160, length: 0.22, gain: 0.3, q: 0.75, attack: 0.035 });
    tone(ac, { at: 0.15, from: 170, to: 115, glide: 0.045, length: 0.07, gain: 0.26, attack: 0.005 });
  },
  // Switching to another category: a light, quiet, crisp tactile tap with a soft brush (~36ms), snappy during rapid
  // tab switching and non-musical so it never clashes with completion rings.
  categorySelect(ac) {
    tone(ac, { from: 1350, to: 980, length: 0.022, gain: 0.16, attack: 0.001 });
    whoosh(ac, { from: 2600, to: 1800, length: 0.036, gain: 0.16, q: 1.3, attack: 0.003 });
  },
  // A picture added to a note or task: a quick brush of air as it slides in, landing on two bright notes a fifth
  // apart, lighter than the pop of a new task.
  image(ac) {
    whoosh(ac, { from: 1400, to: 3600, length: 0.07, gain: 0.28, q: 1, attack: 0.02 });
    tone(ac, { type: 'triangle', at: 0.05, from: 1318, length: 0.12, gain: 0.3, attack: 0.003 });
    tone(ac, { type: 'triangle', at: 0.1, from: 1976, length: 0.22, gain: 0.26, attack: 0.003 });
  },
  // The desktop sidebar opening: a dry, papery shuffle that brightens over the 200ms its width slides
  // (--duration-medium in styles.css), ending in a small wooden tap as its edge comes to rest. No musical note,
  // so it never clashes with the rings, and kept quiet, as it's often used.
  sidebarExpand(ac) {
    whoosh(ac, { from: 900, to: 2600, length: 0.18, gain: 0.24, q: 0.55, attack: 0.05 });
    whoosh(ac, { from: 4200, to: 5200, length: 0.15, gain: 0.05, q: 0.7, attack: 0.04 });
    tone(ac, { at: 0.19, from: 1250, to: 1000, length: 0.025, gain: 0.26, attack: 0.001 });
    whoosh(ac, { at: 0.19, from: 2800, to: 2200, length: 0.014, gain: 0.22, q: 1.4, attack: 0.001 });
  },
  // The sidebar closing: the shuffle darkening, and a lower, softer tap, like a drawer pushed shut.
  sidebarCollapse(ac) {
    whoosh(ac, { from: 2600, to: 800, length: 0.18, gain: 0.24, q: 0.55, attack: 0.04 });
    whoosh(ac, { from: 5200, to: 3800, length: 0.12, gain: 0.04, q: 0.7, attack: 0.03 });
    tone(ac, { at: 0.19, from: 820, to: 640, length: 0.03, gain: 0.24, attack: 0.001 });
    whoosh(ac, { at: 0.19, from: 1900, to: 1500, length: 0.016, gain: 0.2, q: 1.4, attack: 0.001 });
  },
  // The Settings blade sliding out from under the desktop sidebar: a smooth brush of air, loudest as it starts, since
  // its 320ms ease-out (account-panel-from-sidebar in styles.css) covers most of the way in the first 120ms. Rounder
  // and lower than the sidebar's papery shuffle, so the two never sound alike, and no musical note, so it never clashes
  // with the rings. A phone's Settings, sliding in from the screen's edge over about the same time, sounds the same.
  bladeOpen(ac) {
    whoosh(ac, { from: 600, to: 1900, length: 0.2, gain: 0.26, q: 0.9, attack: 0.025 });
  },
  // Sliding back under the sidebar: the brush falling and swelling as the blade picks up speed over its 180ms ease-in.
  bladeClose(ac) {
    whoosh(ac, { from: 1900, to: 600, length: 0.18, gain: 0.24, q: 0.9, attack: 0.12 });
  },
  // A list's Completed section opening: a soft unfolding brush of air ending in a single quiet tactile settle click,
  // matching its ~220ms unfold (--completed-open in styles.css).
  completedOpen(ac) {
    whoosh(ac, { from: 1100, to: 2300, length: 0.2, gain: 0.16, q: 0.75, attack: 0.04 });
    tone(ac, { at: 0.2, from: 1800, to: 1500, length: 0.016, gain: 0.16, attack: 0.001 });
    whoosh(ac, { at: 0.2, from: 3600, to: 3000, length: 0.012, gain: 0.12, q: 1.5, attack: 0.001 });
  },
  // Closing: a soft folding brush darkening into a quieter, lower settle click over ~190ms (--completed-close).
  completedClose(ac) {
    whoosh(ac, { from: 2200, to: 950, length: 0.17, gain: 0.15, q: 0.75, attack: 0.035 });
    tone(ac, { at: 0.175, from: 1350, to: 1100, length: 0.016, gain: 0.14, attack: 0.001 });
    whoosh(ac, { at: 0.175, from: 2700, to: 2200, length: 0.012, gain: 0.1, q: 1.5, attack: 0.001 });
  },
  // Search opening: an instant, crisp, light airy focus-in tick, distinct from Completed's unfold and Settings' blade.
  searchOpen(ac) {
    tone(ac, { from: 2200, to: 2900, glide: 0.018, length: 0.028, gain: 0.16, attack: 0.001 });
    whoosh(ac, { from: 3800, to: 5600, length: 0.022, gain: 0.14, q: 1.8, attack: 0.002 });
  },
  // Search closing: an instant, lighter airy focus-out tick.
  searchClose(ac) {
    tone(ac, { from: 2600, to: 1850, glide: 0.018, length: 0.026, gain: 0.14, attack: 0.001 });
    whoosh(ac, { from: 5000, to: 3200, length: 0.022, gain: 0.11, q: 1.8, attack: 0.002 });
  },
  // A switch in Settings turned on: the quick double click of a toggle latching, its two edges 18ms apart,
  // the second brighter, with a crisp edge of noise. Its knob jumps at once, so the sound is all at the press.
  switchOn(ac) {
    tone(ac, { from: 1700, length: 0.008, gain: 0.16, attack: 0.001 });
    tone(ac, { at: 0.018, from: 2700, to: 2400, length: 0.022, gain: 0.22, attack: 0.001 });
    whoosh(ac, { at: 0.018, from: 5200, to: 4200, length: 0.012, gain: 0.18, q: 1.6, attack: 0.001 });
  },
  // Turned off: the same latch falling, duller and a little softer.
  switchOff(ac) {
    tone(ac, { from: 2400, length: 0.008, gain: 0.14, attack: 0.001 });
    tone(ac, { at: 0.018, from: 1500, to: 1300, length: 0.022, gain: 0.18, attack: 0.001 });
    whoosh(ac, { at: 0.018, from: 3200, to: 2600, length: 0.012, gain: 0.14, q: 1.6, attack: 0.001 });
  },
  // A choice picked in Settings, such as the week's first day, or a theme shown at once where motion is reduced: one crisp tick, lighter than a switch's
  // double click, as the selection moves.
  choose(ac) {
    tone(ac, { from: 2300, to: 2100, length: 0.016, gain: 0.2, attack: 0.001 });
    whoosh(ac, { from: 5000, to: 4400, length: 0.01, gain: 0.12, q: 1.6, attack: 0.001 });
  },
  // A new theme revealed: a soft, wide brush of air with no musical note, through the whole 550ms the circle grows,
  // quiet as it sets off, fullest as it sweeps across the middle and fading as it reaches the last edges. It rises and
  // brightens into a lighter theme, falls and darkens into a darker one, and stays level between two alike. The
  // longest sound in the app, so it sits a little below the Settings blade's, as people click through several themes
  // in a row. Compare how loud they sound, not their peaks: the short sounds fade as soon as they peak, so over their
  // loudest 200ms they average about a quarter of it, while this one stays near its peak for most of its length.
  // At 0.055 its loudest 200ms averages about 0.05, against about 0.06 for the blade's.
  themeReveal(ac, direction) {
    /** @type {Record<string, [number, number]>} */
    const sweeps = { lighter: [500, 2400], darker: [2400, 500], level: [900, 1400] };
    const [from, to] = sweeps[direction ?? ''] ?? [900, 1400];
    const options = { curve: ease, length: THEME_REVEAL_MS / 1000 };
    const stops = [
      sweep(ac, { ...options, from, to, gain: 0.055, q: 0.8 }),
      sweep(ac, { ...options, from: from * 2.6, to: to * 2.6, gain: 0.008, q: 1.1 }),
    ];
    return () => { for (const stop of stops) stop(); };
  },
  // A list dropped on a category tab: a quick falling swoop, as the list flies into the tab.
  move(ac) {
    tone(ac, { from: 1200, to: 480, length: 0.13, gain: 0.4, attack: 0.006 });
  },
  // Someone shared a list or category, or asked this person to take a list over: two warm bell-like notes rising a
  // fourth (G5 to C6), each paired with a pulse of the invite banner, then decaying together over SHARE_INVITE_PULSE_MS.
  // Lower and warmer than the task-complete ring so an arrival from someone else never sounds like a ticked box.
  shareInvite(ac) {
    const fade = ac.createGain();
    fade.connect(/** @type {GainNode} */ (output));
    const step = SHARE_INVITE_STEP_MS / 1000;
    const tail = (SHARE_INVITE_PULSE_MS - SHARE_INVITE_STEP_MS) / 1000;
    tone(ac, { from: 784, length: 0.28, gain: 0.34, attack: 0.006, destination: fade });
    tone(ac, { from: 1568, length: 0.14, gain: 0.07, attack: 0.004, destination: fade });
    tone(ac, { at: step, from: 1046, length: tail, gain: 0.4, attack: 0.006, destination: fade });
    tone(ac, { at: step, from: 2093, length: 0.28, gain: 0.08, attack: 0.004, destination: fade });
    return () => {
      fade.gain.setTargetAtTime(0, ac.currentTime, 0.015);
    };
  },
};

/**
 * Returns a function that stops the sound, for one that lasts as long as an animation that can be cut short.
 * @param {SoundName} name
 * @param {number} [delay] Milliseconds to wait, for an animation that starts later.
 * @param {string} [detail] What the sound needs to know, such as the direction of a theme reveal.
 * @returns {() => void}
 */
export function playSound(name, delay = 0, detail = undefined) {
  return soundsEnabled() ? play(name, delay, detail) : () => {};
}

/**
 * For the homepage's sample board, which has its own sound switch, off until the visitor turns it on, so the
 * board's Sound effects setting doesn't apply.
 * @param {SoundName} name
 * @param {number} [delay] Milliseconds to wait, for an animation that starts later.
 * @param {string} [detail] What the sound needs to know, such as the direction of a theme reveal.
 */
export function playDemoSound(name, delay = 0, detail = undefined) {
  play(name, delay, detail);
}

/** Wakes the audio inside a click, such as the homepage demo's Play, for sounds that follow it a moment later. */
export function wakeDemoSounds() {
  try { audio(); } catch { /* Sound is never required. */ }
}

/** @type {(() => void)[]} */
const waiting = [];
/** @type {MessagePort | null} */
let nextTask = null;

// Firefox holds the audio clock still while a task runs and hands its notes over only when the task ends, so a
// sound asked for amid other work, as a drop is while the board settles, was timed for a moment already past and
// a short click was lost whole. Each sound starts in a task of its own instead, in the order asked for. One task
// later isn't enough: Firefox moves the clock on in tasks it queues as the work goes, and a task queued amid that
// work runs ahead of the ones for the work still to come, so it would read the old time when more work follows
// the sound. That first task queues a second, which runs behind them all, and the sound starts there.
/** @param {() => void} start */
function afterTask(start) {
  if (!nextTask) {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      if (data === 'queued') channel.port2.postMessage('ready');
      else waiting.shift()?.();
    };
    nextTask = channel.port2;
  }
  waiting.push(start);
  nextTask.postMessage('queued');
}

/**
 * @param {SoundName} name
 * @param {number} delay
 * @param {string} [detail]
 * @returns {() => void}
 */
function play(name, delay, detail = undefined) {
  // Stopped before it starts, it never does.
  let stopped = false;
  /** @type {(() => void) | null} */
  let stopSound = null;
  const stop = () => {
    stopped = true;
    try { stopSound?.(); } catch { /* Sound is never required for an interaction. */ }
    stopSound = null;
  };
  if (document.visibilityState !== 'visible') return stop;
  try {
    const ac = audio();
    if (!ac) return stop;
    // A sound that isn't following a press (such as an arriving share invite) cannot wake a page's audio before the
    // person has interacted with it; waiting on resume() would only play it late, on their first click.
    if (ac.state !== 'running' && navigator.userActivation?.hasBeenActive === false) return stop;
    const askedAt = performance.now();
    const start = () => {
      if (stopped) return;
      try {
        soundDelay = Math.max(0, delay - (performance.now() - askedAt)) / 1000;
        const result = sounds[name](ac, detail);
        if (typeof result === 'function') stopSound = result;
      } catch { /* Sound is never required for an interaction. */ }
      finally { soundDelay = 0; }
    };
    // Audio released after IDLE_MS takes a moment to come back, and notes scheduled before then can be cut
    // or lost, a short click entirely, so a sound that finds it asleep waits until it is running again.
    if (ac.state === 'running') afterTask(start);
    else ac.resume().then(start, () => {});
  } catch { /* Sound is never required for an interaction. */ }
  return stop;
}
