import { readPairingLink } from './pairing.js';
import { copy as t } from './text.js';
import { button, compactDialogHTML } from './view.js';

let decoder;
function loadDecoder() {
  decoder ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('./jsQR.js', import.meta.url);
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      decoder = null;
      reject(new Error('Could not load the QR decoder.'));
    };
    document.head.append(script);
  });
  return decoder;
}

export function showPairingScanner({ dialog, open, close, back, approve }) {
  const content = `
    <p class="dialog-description">Scan the code displayed on the device you want to add. You can also paste the Noticas pairing link.</p>
    <video class="qr-preview" playsinline muted aria-hidden="true" hidden></video>
    <p class="dialog-description" role="status"></p>
    <div><label class="field-label" for="pairing-link">Pairing link</label>
      <input id="pairing-link" type="text" inputmode="url" required autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <p class="danger-text" role="alert" hidden></p>`;
  const actions = `${button('dialog.back', t.back, null, 'secondary-button')}
    <button class="primary-button" type="submit">Check link</button>`;
  open(compactDialogHTML(t.scanPairingCode, content, actions, { wide: true, form: true }));
  dialog.querySelector('#dialog-title').focus();
  const video = dialog.querySelector('video');
  const status = dialog.querySelector('[role="status"]');
  const form = dialog.querySelector('form');
  const link = form.querySelector('input');
  const alert = form.querySelector('[role="alert"]');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let stream;
  let timer;
  let closed = false;

  function stop() {
    closed = true;
    clearTimeout(timer);
    stream?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    link.value = '';
    document.removeEventListener('visibilitychange', pauseIfHidden);
  }
  function pauseIfHidden() {
    if (!document.hidden || !stream) return;
    clearTimeout(timer);
    stream.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    video.hidden = true;
    status.textContent = 'Camera paused. Reopen the scanner to scan, or paste the pairing link.';
  }
  function accept(request) {
    stop();
    dialog.addEventListener('close', () => approve(request), { once: true });
    close(true);
  }
  dialog.addEventListener('close', stop, { once: true });
  document.addEventListener('visibilitychange', pauseIfHidden);

  form.querySelector('[data-action="dialog.back"]').onclick = () => {
    dialog.removeEventListener('close', stop);
    stop();
    back();
  };
  form.onsubmit = event => {
    event.preventDefault();
    const request = readPairingLink(link.value);
    if (request) accept(request);
    else {
      alert.textContent = 'Use a Noticas pairing link from the device you want to add.';
      alert.hidden = false;
    }
  };
  link.oninput = () => { alert.hidden = true; };

  async function start() {
    try {
      if (!context || !navigator.mediaDevices) throw new Error('Camera unavailable');
      // Load the pinned decoder only when opening the camera screen.
      await loadDecoder();
      if (closed || !video.isConnected) return;
      status.textContent = 'Opening camera…';
      const capture = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' } },
      });
      if (closed || document.hidden || !video.isConnected) {
        capture.getTracks().forEach(track => track.stop());
        if (!closed) status.textContent = 'Camera paused. Reopen the scanner or paste the pairing link.';
        return;
      }
      stream = capture;
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (closed || video.hidden) return;
      status.textContent = 'Point the camera at the Noticas pairing code.';
      scan();
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      video.srcObject = null;
      video.hidden = true;
      if (!closed) status.textContent = 'Camera unavailable. Allow camera access or paste the pairing link.';
    }
  }
  function scan() {
    if (closed || video.hidden) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = window.jsQR(data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
      if (result) {
        const request = readPairingLink(result.data);
        if (request) return accept(request);
        status.textContent = 'This is a different QR code. Scan the code shown in Noticas.';
      }
    }
    timer = setTimeout(scan, 175);
  }

  start();
}
