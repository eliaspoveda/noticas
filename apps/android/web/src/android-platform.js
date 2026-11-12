import { themeAppearance } from './theme.js';

let port;
let shareHandler;
let lastShareId;

if (typeof window !== 'undefined') window.addEventListener('message', event => {
  if (port || event.data !== 'noticas-android' || event.ports?.length !== 1) return;
  port = event.ports[0];
  port.onmessage = ({ data }) => {
    const { type, id, text, visible } = JSON.parse(data);
    if (type === 'keyboard') {
      document.documentElement.toggleAttribute('data-native-keyboard-open', visible);
      document.dispatchEvent(new Event('noticas-keyboardchange'));
      return;
    }
    if (type !== 'share' || !shareHandler || id === lastShareId) return;
    lastShareId = id;
    shareHandler(text, () => send({ type: 'shareFinished', id }));
  };
  updateAppearance();
  if (shareHandler) send({ type: 'ready' });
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

export function exportToFiles(backup, filename) {
  return send({ type: 'exportBackup', backup, filename });
}

export function androidHaptic() {
  return send({ type: 'haptic' });
}
