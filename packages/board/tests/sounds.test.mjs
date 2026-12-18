import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHARE_INVITE_DELAY_MS, SHARE_INVITE_PULSE_MS, SHARE_INVITE_STEP_MS } from '../src/sounds.js';
import { colorThemes, revealDirection } from '../src/theme.js';
import { themeColors } from './theme-colors.mjs';

test('the reveal sounds lighter into a light theme, darker into a dark one, and level between two alike', () => {
  // The page's background, --paper, as the browser hands it over: a hex colour.
  const background = theme => '#' + themeColors(theme).color('paper').slice(0, 3)
    .map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
  for (const light of colorThemes.light) {
    for (const dark of colorThemes.dark) {
      assert.equal(revealDirection(background(dark), background(light)), 'lighter', `${dark} to ${light}`);
      assert.equal(revealDirection(background(light), background(dark)), 'darker', `${light} to ${dark}`);
    }
  }
  for (const kind of ['light', 'dark']) {
    for (const from of colorThemes[kind]) {
      for (const to of colorThemes[kind]) assert.equal(revealDirection(background(from), background(to)), 'level', `${from} to ${to}`);
    }
  }
});

test('a background the reveal cannot read sounds level', () => {
  assert.equal(revealDirection('', '#ffffff'), 'level');
  assert.equal(revealDirection('rgb(0, 0, 0)', '#fff'), 'level');
  assert.equal(revealDirection('#000', '#fff'), 'lighter');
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
