import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SHARE_INVITE_DELAY_MS, SHARE_INVITE_PULSE_MS, SHARE_INVITE_STEP_MS } from '../src/sounds.js';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

test('the share invite pulse starts when the slide-in ends and lasts as long as the chime', () => {
  const slow = /--duration-slow:(\d+)ms/.exec(css);
  assert.ok(slow, 'styles.css defines --duration-slow');
  assert.equal(Number(slow[1]), SHARE_INVITE_DELAY_MS);

  const pulse = /#share-invite\.banner-pulsing::after \{ animation:share-invite-pulse (\d+)ms var\(--duration-slow\) ease-out \}/.exec(css);
  assert.ok(pulse, 'styles.css pulses #share-invite after --duration-slow when motion is enabled');
  assert.equal(Number(pulse[1]), SHARE_INVITE_PULSE_MS);

  const reduced = /#share-invite\.banner-pulsing::after \{ animation:share-invite-pulse-reduced (\d+)ms ease-out \}/.exec(css);
  assert.ok(reduced, 'styles.css pulses #share-invite at once when motion is reduced');
  assert.equal(Number(reduced[1]), SHARE_INVITE_PULSE_MS);
});

test('the pulse keyframes peak right after each of the two chime notes', () => {
  const block = /@keyframes share-invite-pulse \{([\s\S]*?)\n\}/.exec(css);
  assert.ok(block, 'styles.css defines @keyframes share-invite-pulse');
  const stops = [...block[1].matchAll(/^\s*(\d+)% \{/gm)].map(match => Number(match[1]));
  assert.equal(stops.length, 3, 'two peaks with a dip between them');
  const [peak1, dip, peak2] = stops;
  const note2At = (SHARE_INVITE_STEP_MS / SHARE_INVITE_PULSE_MS) * 100;
  assert.ok(peak1 > 0 && peak1 < dip, 'first peak follows note 1 and dips before note 2');
  assert.ok(dip < note2At && peak2 > note2At, 'second peak lands right after note 2 starts');
});

function fakeAudioContext(state = 'running') {
  const oscillators = [];
  const gains = [];
  const ac = {
    state,
    currentTime: 10,
    outputLatency: 0,
    baseLatency: 0,
    destination: {},
    resumeCalled: false,
    resume() {
      ac.resumeCalled = true;
      return Promise.resolve();
    },
    suspend() {
      return Promise.resolve();
    },
    createGain() {
      const targetCalls = [];
      const node = {
        gain: {
          value: 1,
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
          setTargetAtTime(...args) { targetCalls.push(args); },
        },
        targetCalls,
        connect(dest) { return dest; },
      };
      gains.push(node);
      return node;
    },
    createOscillator() {
      const osc = {
        type: 'sine',
        startedAt: null,
        stoppedAt: null,
        freq: null,
        frequency: {
          setValueAtTime(hz) { osc.freq = hz; },
          exponentialRampToValueAtTime() {},
        },
        connect(dest) { return dest; },
        start(when) { osc.startedAt = when; },
        stop(when) { osc.stoppedAt = when; },
      };
      oscillators.push(osc);
      return osc;
    },
  };
  return { ac, oscillators, gains };
}

let fresh = 0;
async function withAudio({ state = 'running', hasBeenActive = true } = {}, run) {
  const fake = fakeAudioContext(state);
  const store = new Map([['noticas.sounds.v1', 'on']]);
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevMessageChannel = globalThis.MessageChannel;
  let onVisibilityChange = null;
  globalThis.MessageChannel = /** @type {any} */ (class {
    constructor() {
      const port1 = { onmessage: null };
      const port2 = { postMessage: data => queueMicrotask(() => port1.onmessage?.({ data })) };
      this.port1 = port1;
      this.port2 = port2;
    }
  });
  globalThis.window = /** @type {any} */ ({
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (k, v) => store.set(k, v) },
    AudioContext: function AudioContext() { return fake.ac; },
  });
  globalThis.document = /** @type {any} */ ({
    visibilityState: 'visible',
    addEventListener(type, listener) { if (type === 'visibilitychange') onVisibilityChange = listener; },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userActivation: { hasBeenActive } },
  });
  try {
    const sounds = await import(`../src/sounds.js?share-invite=${++fresh}`);
    await run(sounds, fake);
  } finally {
    // Release the idle timer registered by sounds.js so the test process exits at once.
    globalThis.document.visibilityState = 'hidden';
    onVisibilityChange?.();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.MessageChannel = prevMessageChannel;
    if (prevNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
  }
}

test('shareInvite plays two rising notes SHARE_INVITE_STEP_MS apart and fades out if stopped', async () => {
  await withAudio({}, async (sounds, { oscillators, gains }) => {
    const stop = sounds.playSound('shareInvite', SHARE_INVITE_DELAY_MS);
    await new Promise(resolve => setTimeout(resolve, 20));
    const fundamentals = oscillators.filter(osc => osc.freq < 1200);
    assert.equal(fundamentals.length, 2, 'two fundamental notes');
    assert.ok(fundamentals[1].freq > fundamentals[0].freq, 'second note rises above the first');
    const gapMs = Math.round((fundamentals[1].startedAt - fundamentals[0].startedAt) * 1000);
    assert.equal(gapMs, SHARE_INVITE_STEP_MS);
    const totalMs = Math.round((fundamentals[1].stoppedAt - 0.02 - fundamentals[0].startedAt) * 1000);
    assert.equal(totalMs, SHARE_INVITE_PULSE_MS);
    stop();
    assert.ok(gains.some(node => node.targetCalls.some(([target]) => target === 0)), 'stop fades the chime out');
  });
});

test('shareInvite does not queue a late sound before the page has had user interaction', async () => {
  await withAudio({ state: 'suspended', hasBeenActive: false }, async (sounds, { oscillators }) => {
    sounds.playSound('shareInvite', SHARE_INVITE_DELAY_MS);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(oscillators.length, 0);
  });
});
