// Regression tests for createShareInvitesController.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createShareInvitesController } from '../src/share-invites-controller.js';

function fakeElement(initial = {}) {
  const attrs = new Map();
  const el = {
    hidden: false,
    textContent: '',
    dataset: {},
    setAttribute(name, value) { attrs.set(name, String(value)); },
    removeAttribute(name) { attrs.delete(name); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    focus() {},
    ...initial,
  };
  return el;
}

test('shared category invite banner preserves sender display name (fromName)', async () => {
  const prevNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  try {
    const textEl = fakeElement();
    const acceptButton = fakeElement();
    const declineButton = fakeElement();
    const blockButton = fakeElement();
    const showButton = fakeElement();
    const banner = fakeElement({
      hidden: true,
      querySelector(selector) {
        return {
          '#share-invite-text': textEl,
          '[data-action="shareInvite.accept"]': acceptButton,
          '[data-action="shareInvite.decline"]': declineButton,
          '[data-action="shareInvite.block"]': blockButton,
          '[data-action="shareInvite.show"]': showButton,
        }[selector] ?? null;
      },
    });
    const app = { querySelector: selector => (selector === '#share-invite' ? banner : null) };
    const doc = { addEventListener() {}, activeElement: null, body: null };
    const storage = { getItem: () => null, setItem() {}, removeItem() {} };

    const controller = createShareInvitesController({
      doc,
      accountKeys: async () => null,
      animateArrival() {},
      announce() {},
      app,
      getBackups: () => null,
      categoryManager: { open: false },
      closeDialog() {},
      confirmChange() {},
      current: () => undefined,
      dialog: { open: false, dataset: {}, querySelector: () => null, querySelectorAll: () => [] },
      dispatch: () => true,
      images: { collectList: async () => {}, collectSoon() {} },
      narrow: { matches: false },
      noticesChanged() {},
      openAccountDetails() {},
      openBackupsPanel() {},
      openDialog() {},
      openSettingsSurface() {},
      refreshNotificationPrompt() {},
      refreshWhatsNewNotice() {},
      renderApp() {},
      restoreWorkspace: () => undefined,
      scheduleCatchUp() {},
      selectCategory() {},
      shared: {
        invites: async () => [],
        categoryOffers: async () => [{
          categoryId: 'cat-shared-1',
          fromId: 'pat-id',
          from: 'pat@example.com',
          fromName: 'Pat Smith',
          name: 'Trip',
          lists: 2,
          granted: true,
        }],
      },
      showActionError() {},
      showList() {},
      showMenu() {},
      showTrash() {},
      showingShareInvite: () => true,
      storage,
      toasts: { show() {}, dismiss() {}, forTarget: () => null },
      getBoardNavigation: () => null,
      store: { state: { selectedId: 'cat-1', categories: [{ id: 'cat-1', name: 'Main', lists: [] }], trash: [] }, appStarted: true, sharedBehind: false },
      getSync: () => null,
      getAccount: () => ({ id: 'sam-id', email: 'sam@example.com', name: 'Sam', setName: null }),
      getReminderPush: () => null,
    });

    await controller.checkShareInvites(true);
    assert.equal(banner.hidden, false);
    assert.match(textEl.textContent, /Pat Smith \(pat@example\.com\)/);
    assert.match(textEl.textContent, /Trip/);
    controller.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
  }
});
