import { themeAppearance } from './theme.js';

let port;
let shareHandler;
let openTaskHandler;
let reminderActionsHandler;
let lastShareId;
let refreshHandler;
let reminders;
let shareTargets;
let sentShareTargets;
let backupSaved;

if (typeof window !== 'undefined') window.addEventListener('message', event => {
  if (port || event.data !== 'noticas-android' || event.ports?.length !== 1) return;
  port = event.ports[0];
  port.onmessage = ({ data }) => {
    const { type, id, text, listId, images, visible, value, actions, ...move } = JSON.parse(data);
    if (type === 'keyboardMove') {
      document.dispatchEvent(new CustomEvent('noticas-keyboardmove', { detail: move }));
      return;
    }
    // How loud the sounds play, from 0 to 1: lower while media volume is past the app's ceiling (see sounds.js).
    if (type === 'soundLevel') {
      window.noticasSoundLevel = value;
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
    // A reminder's notification was tapped.
    if (type === 'openTask') {
      openTaskHandler?.(id);
      return;
    }
    // Done or Later was pressed on reminders' notifications. Android keeps each until the board says it is applied.
    if (type === 'reminderActions') {
      if (!reminderActionsHandler || !Array.isArray(actions)) return;
      const applied = reminderActionsHandler(actions);
      if (applied.length) send({ type: 'reminderActionsApplied', keys: applied });
      return;
    }
    if (type === 'refresh') {
      void refreshWorkspace();
      return;
    }
    if (type !== 'share' || !shareHandler || id === lastShareId) return;
    lastShareId = id;
    void sharedImages(images).then(files => {
      // Android shows where the task went, as it returns to the app the text was shared from.
      shareHandler(text, added => send({ type: 'shareFinished', id, ...(added ? { listName: added.listName } : {}) }),
        { listId: listId || undefined, images: files });
    });
  };
  updateAppearance();
  if (reminders !== undefined) send({ type: 'reminders', reminders });
  sendShareTargets();
  if (shareHandler) send({ type: 'ready' });
  if (refreshHandler) send({ type: 'refreshReady' });
});

// Android keeps pictures shared to Noticas in the app's cache and serves them from the page's own origin until the
// share is finished.
async function sharedImages(images = []) {
  const files = await Promise.all(images.map(async ({ id, type }, index) => {
    try {
      const response = await fetch(`/shared/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!response.ok) return null;
      const extension = type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'jpg';
      return new File([await response.blob()], `shared-${index + 1}.${extension}`, { type });
    } catch { return null; }
  }));
  return files.filter(file => file !== null);
}

function updateAppearance() {
  if (port) send({ type: 'appearance', ...themeAppearance() });
}

if (typeof document !== 'undefined') document.addEventListener('noticas-themechange', updateAppearance);

function send(message) {
  if (!port) return false;
  port.postMessage(JSON.stringify(message));
  return true;
}

// Android sends a tapped reminder's task once the board says it is ready, through readyForShares.
export function onOpenTask(handler) {
  openTaskHandler = handler;
}

// `handler` applies what was pressed on reminders' notifications and returns the keys of those it has dealt with,
// applied or no longer applicable. Android sends them once the board is ready, through readyForShares, and again
// whenever another is pressed or the app comes back to the front with some still waiting.
export function onReminderActions(handler) {
  reminderActionsHandler = handler;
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

async function refreshWorkspace() {
  try { await refreshHandler?.(); }
  catch (error) { console.error(error); }
  finally { send({ type: 'refreshFinished' }); }
}

// onSaved runs only once Android has written the file, not when the save is cancelled.
// `backup` is the backup's text, or the bytes of a .zip that holds it with its pictures. The bytes go across in
// pieces, as base64: a message is text, and one message for a whole .zip would be too large.
export function exportToFiles(backup, filename, onSaved) {
  if (typeof backup === 'string') {
    const sent = send({ type: 'exportBackup', backup, filename });
    if (sent) backupSaved = onSaved;
    return sent;
  }
  if (!send({ type: 'exportBackupStart', filename })) return false;
  const PIECE = 384 * 1024;
  for (let at = 0; at < backup.length; at += PIECE) {
    let binary = '';
    const piece = backup.subarray(at, at + PIECE);
    for (let i = 0; i < piece.length; i += 0x8000) binary += String.fromCharCode(...piece.subarray(i, i + 0x8000));
    send({ type: 'exportBackupPiece', data: btoa(binary) });
  }
  send({ type: 'exportBackupEnd' });
  backupSaved = onSaved;
  return true;
}

// While enabled, the keyboard covers the page instead of resizing it, and each keyboard slide arrives
// as a `noticas-keyboardmove` event for the page to animate along with.
export function overlayKeyboard(enabled) {
  return send({ type: 'keyboardOverlay', enabled });
}

// kind is 'confirm', 'reject', 'pickup', 'step', 'slot', 'threshold' or 'tick'.
export function androidHaptic(kind = 'tick') {
  return send({ type: 'haptic', kind });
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

// Android's share sheet offers these lists, so text can be shared straight into one.
// The latest lists are kept until the app connects.
export function setShareTargets(targets) {
  shareTargets = JSON.stringify(targets);
  sendShareTargets();
}

function sendShareTargets() {
  if (shareTargets === undefined || shareTargets === sentShareTargets) return;
  if (send({ type: 'shareTargets', targets: JSON.parse(shareTargets) })) sentShareTargets = shareTargets;
}
