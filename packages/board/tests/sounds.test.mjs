import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  const whooshes = [];
  const gains = [];
  const ac = {
    state,
    sampleRate: 48000,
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
    createBuffer(channels, length) {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    },
    createBufferSource() {
      const src = {
        buffer: null,
        loop: false,
        startedAt: null,
        stoppedAt: null,
        filter: null,
        connect(dest) {
          if (dest && 'Q' in dest) src.filter = dest;
          return dest;
        },
        start(when) { src.startedAt = when; },
        stop(when) { src.stoppedAt = when; },
      };
      whooshes.push(src);
      return src;
    },
    createBiquadFilter() {
      const filter = {
        type: 'lowpass',
        Q: { value: 1 },
        from: null,
        to: null,
        frequency: {
          setValueAtTime(hz) { filter.from = hz; },
          exponentialRampToValueAtTime(hz) { filter.to = hz; },
          setValueCurveAtTime() {},
        },
        connect(dest) { return dest; },
      };
      return filter;
    },
    createGain() {
      const targetCalls = [];
      const node = {
        gain: {
          value: 1,
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
          setTargetAtTime(...args) { targetCalls.push(args); },
          setValueCurveAtTime() {},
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
        toFreq: null,
        frequency: {
          setValueAtTime(hz) { osc.freq = hz; },
          exponentialRampToValueAtTime(hz) { osc.toFreq = hz; },
        },
        connect(dest) { return dest; },
        start(when) { osc.startedAt = when; },
        stop(when) { osc.stoppedAt = when; },
      };
      oscillators.push(osc);
      return osc;
    },
  };
  return { ac, oscillators, whooshes, gains };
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

test('delete sounds scale naturally from task to list to category without slide-whistle sine sweeps', async () => {
  const capture = async name => {
    let result;
    await withAudio({}, async (sounds, fake) => {
      sounds.playSound(name);
      await new Promise(resolve => setTimeout(resolve, 20));
      result = fake;
    });
    return result;
  };
  const taskDel = await capture('delete');
  const listDel = await capture('listDelete');
  const catDel = await capture('categoryDelete');

  // All three are whoosh-led and fall in frequency, getting deeper by object size.
  assert.equal(taskDel.oscillators.length, 0);
  assert.ok(listDel.whooshes.length >= 2, 'listDelete uses fuller layered falling whooshes');
  assert.ok(catDel.whooshes.length >= 2, 'categoryDelete uses deeper layered falling whooshes');
  assert.ok(taskDel.whooshes[0].filter.from > listDel.whooshes[0].filter.from, 'listDelete is lower than task delete');
  assert.ok(listDel.whooshes[0].filter.from > catDel.whooshes[0].filter.from, 'categoryDelete is deeper than listDelete');

  // Settle transients are brief, low, and non-musical (no long 620->260 / 466->196 pitch glides).
  assert.equal(listDel.oscillators.length, 1);
  assert.ok(listDel.oscillators[0].freq <= 250 && (listDel.oscillators[0].stoppedAt - 0.02 - listDel.oscillators[0].startedAt) <= 0.06);
  assert.equal(catDel.oscillators.length, 1);
  assert.ok(catDel.oscillators[0].freq < listDel.oscillators[0].freq, 'categoryDelete settle is deeper than listDelete');
  assert.ok((catDel.oscillators[0].stoppedAt - 0.02 - catDel.oscillators[0].startedAt) <= 0.08);
});

test('categorySelect is a crisp, short (~30-45ms) tactile tap + soft brush', async () => {
  await withAudio({}, async (sounds, { oscillators, whooshes }) => {
    sounds.playSound('categorySelect');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(oscillators.length, 1);
    assert.equal(whooshes.length, 1);
    const totalMs = Math.round((Math.max(oscillators[0].stoppedAt, whooshes[0].stoppedAt) - 0.02 - oscillators[0].startedAt) * 1000);
    assert.ok(totalMs >= 25 && totalMs <= 45, `expected 25-45ms, got ${totalMs}ms`);
  });
});

test('completedOpen/Close and searchOpen/Close are genuinely distinct gestures', async () => {
  const capture = async name => {
    let result;
    await withAudio({}, async (sounds, fake) => {
      sounds.playSound(name);
      await new Promise(resolve => setTimeout(resolve, 20));
      result = fake;
    });
    return result;
  };
  const compOpen = await capture('completedOpen');
  const compClose = await capture('completedClose');
  const searchOpen = await capture('searchOpen');
  const searchClose = await capture('searchClose');

  // Completed open/close: unfolding/folding brush + a single delayed settle click (~220ms / ~190ms).
  assert.equal(compOpen.oscillators.length, 1);
  assert.equal(compOpen.whooshes.length, 2);
  assert.ok(compOpen.whooshes[0].filter.to > compOpen.whooshes[0].filter.from, 'completedOpen brush rises');
  assert.ok(compClose.whooshes[0].filter.to < compClose.whooshes[0].filter.from, 'completedClose brush falls');
  const compOpenMs = Math.round((compOpen.oscillators[0].stoppedAt - 0.02 - compOpen.whooshes[0].startedAt) * 1000);
  const compCloseMs = Math.round((compClose.oscillators[0].stoppedAt - 0.02 - compClose.whooshes[0].startedAt) * 1000);
  assert.ok(compOpenMs >= 200 && compOpenMs <= 240, `completedOpen ${compOpenMs}ms`);
  assert.ok(compCloseMs >= 175 && compCloseMs <= 210, `completedClose ${compCloseMs}ms`);

  // Search open/close: instant single bright focus-in / focus-out tick (<40ms).
  assert.equal(searchOpen.oscillators.length, 1);
  assert.equal(searchOpen.whooshes.length, 1);
  assert.ok(searchOpen.oscillators[0].toFreq > searchOpen.oscillators[0].freq, 'searchOpen flicks up');
  assert.ok(searchClose.oscillators[0].toFreq < searchClose.oscillators[0].freq, 'searchClose flicks down');
  const searchOpenMs = Math.round((searchOpen.oscillators[0].stoppedAt - 0.02 - searchOpen.oscillators[0].startedAt) * 1000);
  assert.ok(searchOpenMs <= 40, `searchOpen should be instant, got ${searchOpenMs}ms`);
});

test('Web and Android sound catalogs stay in parity and unused helpers are removed', () => {
  const webSrc = readFileSync(new URL('../src/sounds.js', import.meta.url), 'utf8');
  const androidSrc = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/Sounds.java', import.meta.url), 'utf8');

  assert.doesNotMatch(webSrc, /function (ticks|clicks)\(/, 'unused ticks/clicks helpers removed on Web');
  assert.doesNotMatch(androidSrc, /void (ticks|clicks)\(/, 'unused ticks/clicks helpers removed on Android');

  const soundsBlock = webSrc.match(/const sounds = \{([\s\S]*?)\n\};/)?.[1] ?? '';
  const webNames = [...soundsBlock.matchAll(/^\s{2}([a-zA-Z0-9_]+)\(ac/gm)].map(m => m[1]);
  const androidNames = [...androidSrc.matchAll(/case "([a-zA-Z0-9_]+)":/g)].map(m => m[1]);

  const webOnly = new Set(['sidebarExpand', 'sidebarCollapse']);
  assert.deepEqual(
    webNames.filter(name => !webOnly.has(name)).sort(),
    [...androidNames].sort(),
    'Android Sounds.java must mirror every non-desktop-sidebar sound in sounds.js',
  );
});
