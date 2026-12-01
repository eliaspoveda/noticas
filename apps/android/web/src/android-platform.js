import { themeAppearance } from './theme.js';

let port;
let shareHandler;
let lastShareId;
let refreshHandler;
let reminders;
let backupSaved;

if (typeof window !== 'undefined') window.addEventListener('message', event => {
  if (port || event.data !== 'noticas-android' || event.ports?.length !== 1) return;
  port = event.ports[0];
  port.onmessage = ({ data }) => {
    const { type, id, text, visible, value, ...move } = JSON.parse(data);
    if (type === 'keyboardMove') {
      document.dispatchEvent(new CustomEvent('noticas-keyboardmove', { detail: move }));
      return;
    }
    if (type === 'bottomSafeInset') {
      document.documentElement.style.setProperty('--android-bottom-inset', `${value}px`);
      return;
    }
    if (type === 'keyboard') {
      document.documentElement.toggleAttribute('data-native-keyboard-open', visible);
      document.dispatchEvent(new Event('noticas-keyboardchange'));
      return;
    }
    if (type === 'backupSaved') {
      backupSaved?.();
      backupSaved = undefined;
      return;
    }
    if (type === 'refresh') {
      void refreshWorkspace();
      return;
    }
    if (type !== 'share' || !shareHandler || id === lastShareId) return;
    lastShareId = id;
    shareHandler(text, () => send({ type: 'shareFinished', id }));
  };
  updateAppearance();
  if (reminders !== undefined) send({ type: 'reminders', reminders });
  if (shareHandler) send({ type: 'ready' });
  if (refreshHandler) send({ type: 'refreshReady' });
});

function updateAppearance() {
  if (port) send({ type: 'appearance', ...themeAppearance() });
}

if (typeof document !== 'undefined') document.addEventListener('noticas-themechange', updateAppearance);

function send(message) {
  if (!port) return false;
  port.postMessage(JSON.stringify(message));
  return true;
}

export function readyForShares(handler) {
  shareHandler = handler;
  send({ type: 'ready' });
}

export function readyForRefresh(canPull, refresh) {
  window.noticasCanPullToRefresh = canPull;
  refreshHandler = refresh;
  send({ type: 'refreshReady' });
}

export function refreshFromMenu() {
  if (!send({ type: 'refreshFromMenu' })) void refreshWorkspace();
}

async function refreshWorkspace() {
  try { await refreshHandler?.(); }
  catch (error) { console.error(error); }
  finally { send({ type: 'refreshFinished' }); }
}

// onSaved runs only once Android has written the file, not when the save is cancelled.
export function exportToFiles(backup, filename, onSaved) {
  const sent = send({ type: 'exportBackup', backup, filename });
  if (sent) backupSaved = onSaved;
  return sent;
}

// While enabled, the keyboard covers the page instead of resizing it, and each keyboard slide arrives
// as a `noticas-keyboardmove` event for the page to animate along with.
export function overlayKeyboard(enabled) {
  return send({ type: 'keyboardOverlay', enabled });
}

export function androidHaptic() {
  return send({ type: 'haptic' });
}

// The app schedules system notifications for these reminders, so they arrive while it is closed.
// The latest list is kept until the app connects.
export function scheduleReminders(list) {
  reminders = list;
  send({ type: 'reminders', reminders });
}

export function requestNotifications() {
  return send({ type: 'requestNotifications' });
}
