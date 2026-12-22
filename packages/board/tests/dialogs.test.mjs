import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmOver, dismissOnBackdrop, isOwnPress, mountPopoverMenu, pushHistoryOverlay } from '../src/dialogs.js';

test('a press inside a confirmation opened on top of a dialog is not that dialog’s backdrop', () => {
  const blade = { name: 'Settings' };
  const confirmation = { name: 'Delete completed tasks?' };
  const at = (owner, floating = null) => ({ closest: selector => (selector === 'dialog' ? owner : floating) });
  assert.equal(isOwnPress(blade, at(blade)), true, 'a press in the blade, or on its backdrop, is its own');
  assert.equal(isOwnPress(blade, at(confirmation)), false, 'a press in the confirmation, even past the blade’s edge');
  assert.equal(isOwnPress(blade, at(null)), true);
  assert.equal(isOwnPress(blade, at(blade, 'menu')), false, 'nor a press in a menu, or its backdrop, opened from the dialog');
});

test('dismissOnBackdrop respects an AbortSignal so scoped dialogs clean up listeners', () => {
  const listeners = new Map();
  const surface = {
    getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 300 }),
    addEventListener(type, fn, options) {
      const list = listeners.get(type) ?? [];
      list.push({ fn, options });
      listeners.set(type, list);
      options?.signal?.addEventListener('abort', () => {
        listeners.set(type, (listeners.get(type) ?? []).filter(entry => entry.fn !== fn));
      }, { once: true });
    },
  };
  const ac = new AbortController();
  let dismissed = 0;
  dismissOnBackdrop(surface, () => { dismissed += 1; }, () => true, { signal: ac.signal });
  assert.equal(listeners.get('pointerdown')?.length, 1);
  assert.equal(listeners.get('click')?.length, 1);

  ac.abort();
  assert.equal(listeners.get('pointerdown')?.length, 0);
  assert.equal(listeners.get('click')?.length, 0);
  assert.equal(dismissed, 0);
});

test('pushHistoryOverlay pushes state, handles popstate, and backs out on explicit close', () => {
  const previousWindow = globalThis.window;
  const listeners = new Map();
  let state = { base: true };
  let backs = 0;
  globalThis.window = {
    history: {
      get state() { return state; },
      pushState(next) { state = next; },
      back() { backs += 1; state = { base: true }; },
    },
    navigator: { userActivation: { hasBeenActive: true } },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  try {
    let backed = 0;
    const release = pushHistoryOverlay('testOverlay', () => { backed += 1; });
    assert.equal(state.testOverlay, true);
    assert.ok(listeners.has('popstate'));
    release();
    assert.equal(backs, 1);
    assert.equal(listeners.has('popstate'), false);
    assert.equal(backed, 0);

    const release2 = pushHistoryOverlay('testOverlay', () => { backed += 1; });
    state = { base: true };
    listeners.get('popstate')?.();
    assert.equal(backed, 1);
    release2({ fromHistory: true });
    assert.equal(backs, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('confirmOver supports custom cancelLabel, confirmAction, className, onMount, and onCancel', () => {
  const previousDocument = globalThis.document;
  const makeNode = (tag) => {
    const listeners = new Map();
    return {
      tagName: tag.toUpperCase(),
      className: '',
      innerHTML: '',
      attrs: {},
      closed: false,
      removed: false,
      shown: false,
      setAttribute(name, value) { this.attrs[name] = value; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      querySelector(sel) {
        if (sel === '[data-action="dialog.keep"]' || sel === '[data-action="custom.go"]') {
          return { addEventListener() {} };
        }
        return null;
      },
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
      close() { this.closed = true; listeners.get('close')?.(); },
      remove() { this.removed = true; },
      showModal() { this.shown = true; },
    };
  };
  globalThis.document = { createElement: makeNode };
  try {
    const host = {
      appended: null,
      querySelector: () => null,
      append(el) { this.appended = el; },
    };
    let mounted = null;
    let cancelled = 0;
    const el = confirmOver(host, {
      id: 'draft-discard',
      title: 'Discard?',
      body: 'Unsaved <changes>',
      cancelLabel: 'Keep editing',
      confirmLabel: 'Discard',
      confirmAction: 'custom.go',
      className: 'draft-discard-confirmation',
      onMount(node) { mounted = node; },
      onConfirm() {},
      onCancel() { cancelled += 1; },
    });
    assert.equal(el, mounted);
    assert.equal(host.appended, el);
    assert.equal(el.shown, true);
    assert.equal(el.className, 'discard-confirmation draft-discard-confirmation');
    assert.match(el.innerHTML, /Unsaved &lt;changes&gt;/);
    assert.match(el.innerHTML, /Keep editing/);
    assert.match(el.innerHTML, /data-action="custom\.go"/);
    el.close();
    assert.equal(el.removed, true);
    assert.equal(cancelled, 1);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('mountPopoverMenu sets aria-expanded on trigger rather than anchor when they differ', () => {
  const previousDocument = globalThis.document;
  const previousInnerWidth = globalThis.innerWidth;
  const previousInnerHeight = globalThis.innerHeight;
  const makeEl = () => {
    const attrs = {};
    return {
      attrs,
      style: {},
      offsetWidth: 120,
      offsetHeight: 80,
      setAttribute(k, v) { attrs[k] = v; },
      addEventListener() {},
      matches: () => false,
      closest: () => null,
      getBoundingClientRect: () => ({ left: 100, right: 220, top: 40, bottom: 80, width: 120, height: 40 }),
      append() {},
    };
  };
  globalThis.innerWidth = 400;
  globalThis.innerHeight = 800;
  globalThis.document = {
    createElement: makeEl,
    documentElement: { style: { getPropertyValue: () => '0' } },
    body: { append() {} },
  };
  try {
    const anchor = makeEl();
    const trigger = makeEl();
    const menu = makeEl();
    mountPopoverMenu({ anchor, trigger, menu, animate: false, onClose() {} });
    assert.equal(anchor.attrs['aria-expanded'], undefined);
    assert.equal(trigger.attrs['aria-expanded'], 'true');
  } finally {
    globalThis.document = previousDocument;
    globalThis.innerWidth = previousInnerWidth;
    globalThis.innerHeight = previousInnerHeight;
  }
});
