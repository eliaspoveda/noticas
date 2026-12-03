import { isAndroid } from './platform.js';
import { copy as t } from './text.js';

// The decoder is large, so it loads the first time a camera opens.
let decoder;
function loadDecoder() {
  decoder ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('./jsQR.js', import.meta.url).href;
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

/** Whether this browser can be asked for a camera at all. A computer without one finds out when it asks. */
export const canScan = () => Boolean(navigator.mediaDevices?.getUserMedia);

/** Phones start signing in by QR with their camera; computers start by showing a code. */
export const scanFirst = () => canScan() && (isAndroid || matchMedia('(pointer: coarse)').matches);

/**
 * Reads QR codes with the camera into `video` until `read` accepts one, then stops the camera and hands it to
 * `found`. `read` returns the code, or a message to show for a code it doesn't want. The camera pauses while the
 * page is hidden and stops for good once `video` leaves the page.
 * @template T
 * @param {{ video: HTMLVideoElement, status: Element, read: (text: string) => T | string | null, found: (code: T) => void }} options
 */
export function startQrCamera({ video, status, read, found }) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  /** @type {MediaStream | null} */
  let stream = null;
  let timer = 0;
  let stopped = false;
  const showing = () => !stopped && video.isConnected;

  function release() {
    clearTimeout(timer);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
  }
  function stop() {
    stopped = true;
    release();
    video.hidden = true;
    document.removeEventListener('visibilitychange', visibility);
  }
  function visibility() {
    if (!showing()) return stop();
    if (document.hidden && stream) {
      release();
      video.hidden = true;
      status.textContent = t.scanCameraPaused;
    } else if (!document.hidden && !stream && status.textContent === t.scanCameraPaused) void start();
  }
  document.addEventListener('visibilitychange', visibility);

  async function start() {
    try {
      if (!context || !canScan()) throw new Error('Camera unavailable');
      status.textContent = t.scanOpening;
      await loadDecoder();
      if (!showing()) return;
      const capture = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
      if (!showing() || document.hidden) {
        capture.getTracks().forEach(track => track.stop());
        if (showing()) status.textContent = t.scanCameraPaused;
        return;
      }
      stream = capture;
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (!showing() || !stream) return;
      status.textContent = t.scanPointCamera;
      scan();
    } catch {
      release();
      video.hidden = true;
      if (showing()) status.textContent = t.scanCameraUnavailable;
    }
  }

  function scan() {
    if (!showing()) return stop();
    if (!stream) return;
    if (video.readyState >= 2 && video.videoWidth && context) {
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      // A code drawn on a dark screen can come out inverted, so both ways are tried.
      const result = /** @type {any} */ (window).jsQR(data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
      const code = result ? read(result.data) : null;
      if (typeof code === 'string') status.textContent = code;
      else if (code) {
        stop();
        found(code);
        return;
      }
    }
    timer = setTimeout(scan, 175);
  }

  void start();
  return { stop };
}

/** How the device signing in names itself to the one asked to let it in, such as "Chrome on Android". */
export function deviceName(userAgent = navigator.userAgent, touch = navigator.maxTouchPoints > 1) {
  if (isAndroid) return t.qrDeviceAndroidApp;
  const system = /Android/.test(userAgent) ? 'Android'
    : /iPhone|iPod/.test(userAgent) ? 'iPhone'
      : /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touch) ? 'iPad'
        : /Windows/.test(userAgent) ? 'Windows'
          : /Macintosh|Mac OS X/.test(userAgent) ? 'Mac'
            : /CrOS/.test(userAgent) ? 'ChromeOS'
              : /Linux/.test(userAgent) ? 'Linux' : '';
  const browser = /Edg\//.test(userAgent) ? 'Edge'
    : /Firefox\/|FxiOS\//.test(userAgent) ? 'Firefox'
      : /OPR\//.test(userAgent) ? 'Opera'
        : /Chrome\/|CriOS\//.test(userAgent) ? 'Chrome'
          : /Safari\//.test(userAgent) ? 'Safari' : '';
  if (!browser) return system ? `${t.qrDeviceBrowser} on ${system}` : t.qrDeviceBrowser;
  return system ? `${browser} on ${system}` : browser;
}
