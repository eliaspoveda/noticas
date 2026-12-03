import { newQrSignIn, newQrSignInKeys, openQrSignIn, QR_SIGN_IN_LIFETIME_MS, readQrSignInCode, sealQrSignInRequest } from './core.js';
import { canScan, deviceName, scanFirst, startQrCamera } from './qr-camera.js';
import { authUnavailable } from './self-service-auth.js';
import { copy as t, escapeHTML as e } from './text.js';

// How often the device signing in asks whether its sign-in was answered, how long it keeps asking about a code it
// has replaced (for someone who scanned it just before it changed and is still confirming), and how long it waits
// for a signed-in device whose code it scanned to allow the sign-in.
const POLL_MS = 2000;
const REPLACED_GRACE_MS = 60 * 1000;
const ALLOW_WAIT_MS = 3 * 60 * 1000;

/** Draws a QR code as SVG, dark on a white square with the quiet zone readers need, whatever the theme. */
export async function qrCodeSVG(text, label) {
  const { default: qrcode } = await import('./qrcode.js');
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const size = count + quiet * 2;
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let column = 0; column < count; column++) {
      if (!qr.isDark(row, column)) continue;
      let run = 1;
      while (column + run < count && qr.isDark(row, column + run)) run++;
      path += `M${column + quiet} ${row + quiet}h${run}v1h-${run}z`;
      column += run - 1;
    }
  }
  return `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="${e(label)}" shape-rendering="crispEdges">`
    + `<rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Replaces the sign-in form with signing in by QR code, either way round: this device shows a code for a signed-in
 * device to scan, or scans the code a signed-in device shows. `openSession` saves the session and opens the board,
 * as after a password sign-in.
 */
export function showQrSignIn({ panel, createClient, openSession, back }) {
  panel.innerHTML = `<section class="signin-form qr-sign-in" aria-labelledby="auth-title">
      <h1 id="auth-title" tabindex="-1">${t.qrSignIn}</h1>
      <p class="signin-hint qr-sign-in-steps"></p>
      <div class="qr-sign-in-code" aria-busy="true" hidden></div>
      <video class="qr-preview" playsinline muted aria-hidden="true" hidden></video>
      <p class="signin-hint qr-sign-in-status" role="status"></p>
      <div class="signin-error danger-text" role="alert"></div>
      <div class="signin-auth-actions">
        <button type="button" class="text-button" data-auth-back>${t.backToSignIn}</button>
        <button type="button" class="text-button" data-qr-switch hidden></button>
      </div>
    </section>`;
  const section = panel.querySelector('section');
  const steps = section.querySelector('.qr-sign-in-steps');
  const box = section.querySelector('.qr-sign-in-code');
  const status = section.querySelector('[role="status"]');
  const alert = section.querySelector('[role="alert"]');
  const switcher = /** @type {HTMLButtonElement} */ (section.querySelector('[data-qr-switch]'));
  const client = createClient();
  // Each mode, and each scan, runs while its turn is current; switching starts a new turn and the old one stops.
  let turn = 0;
  let mode = scanFirst() ? 'scan' : 'show';
  let camera = null;
  let finishing = false;
  const isCurrent = () => section.isConnected;
  const live = current => current === turn && isCurrent() && !finishing;

  section.querySelector('[data-auth-back]').onclick = () => {
    leave();
    back();
  };
  switcher.onclick = () => begin(mode === 'scan' ? 'show' : 'scan');
  section.querySelector('h1').focus();

  function leave() {
    turn++;
    camera?.stop();
    void client.auth.dispose();
  }

  function begin(next) {
    turn++;
    camera?.stop();
    camera = null;
    mode = next;
    alert.textContent = status.textContent = '';
    switcher.hidden = !canScan();
    switcher.textContent = mode === 'scan' ? t.qrShowInstead : t.qrScanInstead;
    box.hidden = mode !== 'show';
    section.querySelector('video').hidden = true;
    if (mode === 'show') void showCodes(turn);
    else scan(turn);
  }

  // Showing a code: a new one every two minutes, asking every two seconds whether any recent one was answered.
  async function showCodes(current) {
    steps.textContent = t.qrShowSteps;
    box.setAttribute('aria-busy', 'true');
    box.replaceChildren();
    /** @type {{ id: string, privateKey: CryptoKey, code: string, expires: number }[]} */
    let requests = [];
    const paused = () => document.hidden;
    while (live(current)) {
      // Nobody can scan a screen that isn't showing, so a hidden page stops asking until it shows again.
      if (paused()) {
        status.textContent = t.qrSignInPaused;
        await wait(POLL_MS / 2);
        continue;
      }
      try {
        if (!requests.length || Date.now() >= requests[0].expires) {
          const first = !requests.length;
          const request = { ...await newQrSignIn(), expires: Date.now() + QR_SIGN_IN_LIFETIME_MS };
          const svg = await qrCodeSVG(request.code, t.qrSignInImage);
          if (!live(current)) return;
          requests = [request, ...requests.filter(old => old.expires + REPLACED_GRACE_MS > Date.now())].slice(0, 2);
          box.innerHTML = svg;
          box.removeAttribute('aria-busy');
          status.textContent = first ? t.qrSignInWaiting : t.qrSignInRenewed;
        } else if (status.textContent === t.qrSignInPaused) status.textContent = t.qrSignInWaiting;
        if (!navigator.onLine) alert.textContent = t.qrSignInOffline;
        else {
          for (const request of requests) {
            const { data } = await client.rpc('noticas_take_qr_sign_in', { p_id: request.id });
            if (!live(current)) return;
            if (typeof data === 'string' && data) {
              if (await finish(request, data)) return;
              // The answered code is spent, so a new one takes its place.
              requests = [];
              break;
            }
          }
          if (alert.textContent === t.qrSignInOffline) alert.textContent = '';
        }
      } catch {
        // The answer waits on the server for a while, so a failed request only delays it.
      }
      await wait(POLL_MS);
    }
  }

  // Scanning the code of a signed-in device, then asking it to let this device in.
  function scan(current) {
    steps.textContent = t.qrScanSteps;
    const video = /** @type {HTMLVideoElement} */ (section.querySelector('video'));
    camera = startQrCamera({
      video, status,
      read: text => {
        const code = readQrSignInCode(text);
        if (code?.kind === 'offer') return code;
        return code ? t.qrScanNeedsSignedIn : t.scanOtherCode;
      },
      found: offer => { if (live(current)) void ask(current, /** @type {{ id: string, secret: string }} */ (offer)); },
    });
  }

  async function ask(current, offer) {
    status.textContent = t.qrAsking;
    alert.textContent = '';
    try {
      const keys = await newQrSignInKeys(offer.id);
      const request = await sealQrSignInRequest(offer, { publicKey: keys.publicKey, device: deviceName() });
      const { data: asked, error } = await client.rpc('noticas_request_qr_sign_in', { p_id: offer.id, p_request: request });
      if (!live(current)) return;
      if (error || asked !== true) {
        alert.textContent = error ? (navigator.onLine ? t.qrSignInFailed : t.qrSignInOffline) : t.qrOfferUsed;
        return scan(current);
      }
      const until = Date.now() + ALLOW_WAIT_MS;
      while (live(current) && Date.now() < until) {
        await wait(POLL_MS);
        if (!live(current)) return;
        const { data } = await client.rpc('noticas_take_qr_sign_in', { p_id: offer.id }).then(result => result, () => ({ data: null }));
        if (!live(current)) return;
        if (typeof data === 'string' && data) {
          if (!await finish(keys, data) && live(current)) scan(current);
          return;
        }
      }
      if (!live(current)) return;
      alert.textContent = t.qrNotAnswered;
      scan(current);
    } catch {
      if (!live(current)) return;
      alert.textContent = t.qrSignInFailed;
      scan(current);
    }
  }

  // Signs in with an answer. Returns true once the board has taken over, false to try again from this page.
  async function finish(request, envelope) {
    finishing = true;
    camera?.stop();
    status.textContent = t.signingIn;
    alert.textContent = '';
    const login = createClient();
    let saved = false;
    try {
      const answer = await openQrSignIn(request, envelope);
      const { data, error } = await login.auth.verifyOtp({ token_hash: answer.token, type: 'magiclink' });
      if (!isCurrent()) return true;
      if (error || !data?.session) {
        alert.textContent = authUnavailable(error) ? t.signInUnavailable : t.qrSignInFailed;
        return false;
      }
      if (data.session.user?.id !== answer.user) {
        alert.textContent = t.qrSignInSwitched;
        return false;
      }
      const result = await openSession(data.session, null, isCurrent, answer.key);
      saved = result.saved;
      if (result.error && isCurrent()) alert.textContent = result.error;
      return saved || !isCurrent();
    } catch {
      if (isCurrent()) alert.textContent = t.qrSignInFailed;
      return !isCurrent();
    } finally {
      if (!saved) await login.auth.signOut({ scope: 'local' }).catch(() => {});
      await login.auth.dispose();
      if (saved || !isCurrent()) leave();
      else {
        finishing = false;
        status.textContent = '';
      }
    }
  }

  begin(mode);
}
