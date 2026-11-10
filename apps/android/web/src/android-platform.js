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

export function sharedTask(text) {
  const [first, ...lines] = text.trim().split(/\r?\n/);
  if (/^https?:\/\/\S+$/i.test(first)) {
    return { title: 'Review shared link', details: text.trim().slice(0, 10000) };
  }
  const details = first.length > 300 ? text.trim() : lines.join('\n').trim();
  return { title: first.slice(0, 300), details: details.slice(0, 10000) };
}
