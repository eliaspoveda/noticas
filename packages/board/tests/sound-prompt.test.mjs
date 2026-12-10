import assert from 'node:assert/strict';
import { test } from 'node:test';

let fresh = 0;
// Each test loads its own copy of sounds.js, so a choice kept for one session doesn't carry into the next test.
async function withDevice(storage, run) {
  globalThis.window = /** @type {any} */ ({ localStorage: storage });
  try { await run(await import(`../src/sounds.js?device=${++fresh}`)); } finally { delete globalThis.window; }
}

function storage() {
  const store = new Map();
  return { store, getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, String(value)); } };
}

const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };

test('sound is off on a device that has not chosen, and the device is asked once', async () => {
  await withDevice(storage(), sounds => {
    assert.equal(sounds.soundsEnabled(), false);
    assert.equal(sounds.soundPromptDue(), true);
  });
});

test('turning sound on is kept and settles the question', async () => {
  const device = storage();
  await withDevice(device, sounds => {
    assert.equal(sounds.setSoundsEnabled(true), true);
    assert.equal(sounds.soundsEnabled(), true);
    assert.equal(sounds.soundPromptDue(), false);
  });
  await withDevice(device, sounds => {
    assert.equal(sounds.soundsEnabled(), true);
    assert.equal(sounds.soundPromptDue(), false);
  });
});

test('keeping sound off is kept and settles the question', async () => {
  const device = storage();
  await withDevice(device, sounds => {
    sounds.setSoundsEnabled(false);
    assert.equal(sounds.soundsEnabled(), false);
    assert.equal(sounds.soundPromptDue(), false);
  });
  await withDevice(device, sounds => assert.equal(sounds.soundPromptDue(), false));
});

test('without storage the question is not asked, and a choice from Settings lasts the session', async () => {
  await withDevice(broken, sounds => {
    assert.equal(sounds.soundPromptDue(), false);
    assert.equal(sounds.soundsEnabled(), false);
    assert.equal(sounds.setSoundsEnabled(true), false);
    assert.equal(sounds.soundsEnabled(), true);
  });
});
