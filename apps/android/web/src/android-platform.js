let port;
let shareHandler;
let lastShareId;

if (typeof window !== 'undefined') window.addEventListener('message', event => {
  if (port || event.data !== 'noticas-android' || event.ports?.length !== 1) return;
  port = event.ports[0];
  port.onmessage = ({ data }) => {
    const { type, id, text } = JSON.parse(data);
    if (type !== 'share' || !shareHandler || id === lastShareId) return;
    lastShareId = id;
    shareHandler(text, () => send({ type: 'shareFinished', id }));
  };
  if (shareHandler) send({ type: 'ready' });
});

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
