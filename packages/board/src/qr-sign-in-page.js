import { acceptQrSignInHello, finishQrSignInHello, newQrSignIn, QR_SIGN_IN_LIFETIME_MS, readQrSignInCode, sayQrSignInHello } from './core.js';
import { canScan, scanFirst, startQrCamera } from './qr-camera.js';
import { qrFailure, takeQrSignInAnswer } from './qr-sign-in-answer.js';
import { authUnavailable } from './self-service-auth.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';

// How often the device signing in asks whether its sign-in was answered, how long it keeps asking about a code it
// has replaced (for someone who scanned it just before it changed), how long it waits for the other device's key
// after scanning its code, and how long it waits for the person to confirm the digits on the signed-in device.
const POLL_MS = 2000;
const REPLACED_GRACE_MS = 60 * 1000;
const REVEAL_WAIT_MS = 30 * 1000;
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
 * device to scan, or scans the code a signed-in device shows. Both devices then show the same digits for the person
 * to compare on the signed-in one, and this device names the account and asks before it signs in. `openSession`
 * saves the session and opens the board, as after a password sign-in.
 */
export function showQrSignIn({ panel, createClient, openSession, back }) {
  panel.innerHTML = `<section class="signin-form qr-sign-in" aria-labelledby="auth-title">
      <h1 id="auth-title" tabindex="-1">${t.qrSignIn}</h1>
      <p class="signin-hint qr-sign-in-steps"></p>
      <div class="qr-sign-in-code" aria-busy="true" hidden></div>
      <video class="qr-preview" playsinline muted aria-hidden="true" hidden></video>
      <p class="qr-check-code" hidden></p>
      <p class="signin-hint qr-sign-in-status" role="status"></p>
      <div class="signin-error danger-text" role="alert"></div>
      <div class="qr-account-actions" hidden>
        <button type="button" class="secondary-button" data-qr-cancel>${t.cancel}</button>
        <button type="button" class="primary-button" data-qr-accept>${t.signIn}</button>
      </div>
      <div class="signin-auth-actions">
        <button type="button" class="text-button" data-auth-back>${t.backToSignIn}</button>
        <button type="button" class="text-button" data-qr-switch hidden></button>
      </div>
    </section>`;
  const section = panel.querySelector('section');
  const title = section.querySelector('h1');
  const steps = section.querySelector('.qr-sign-in-steps');
  const box = section.querySelector('.qr-sign-in-code');
  const check = section.querySelector('.qr-check-code');
  const status = section.querySelector('[role="status"]');
  const alert = section.querySelector('[role="alert"]');
  const accountActions = section.querySelector('.qr-account-actions');
  const switcher = /** @type {HTMLButtonElement} */ (section.querySelector('[data-qr-switch]'));
  const client = createClient();
  // Each mode, and each scan, runs while its turn is current; switching starts a new turn and the old one stops.
  let turn = 0;
  let mode = scanFirst() ? 'scan' : 'show';
  let camera = null;
  let finishing = false;
  /** Answers the open "Sign in as" question, if one is open. @type {((yes: boolean) => void) | null} */
  let decide = null;
  const isCurrent = () => section.isConnected;
  const live = current => current === turn && isCurrent() && !finishing;

  section.querySelector('[data-auth-back]').onclick = () => {
    leave();
    back();
  };
  section.querySelector('[data-qr-accept]').onclick = () => decide?.(true);
  section.querySelector('[data-qr-cancel]').onclick = () => decide?.(false);
  switcher.onclick = () => begin(mode === 'scan' ? 'show' : 'scan');
  title.focus();

  function leave() {
    turn++;
    camera?.stop();
    decide?.(false);
    void client.auth.dispose();
  }

  function begin(next, message = '') {
    turn++;
    camera?.stop();
    camera = null;
    mode = next;
    title.textContent = t.qrSignIn;
    alert.textContent = message;
    status.textContent = '';
    check.hidden = accountActions.hidden = true;
    switcher.hidden = !canScan();
    switcher.textContent = mode === 'scan' ? t.qrShowInstead : t.qrScanInstead;
    box.hidden = mode !== 'show';
    section.querySelector('video').hidden = true;
    if (mode === 'show') void showCodes(turn);
    else scan(turn);
  }

  // Showing a code: a new one every two minutes, asking every two seconds whether any recent one was scanned.
  async function showCodes(current) {
    steps.textContent = t.qrShowSteps;
    box.setAttribute('aria-busy', 'true');
    box.replaceChildren();
    /** @type {(import('./core.js').ShownQrSignIn & { expires: number })[]} */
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
            const { data } = await client.rpc('noticas_qr_sign_in_messages', { p_id: request.id });
            if (!live(current)) return;
            if (typeof data?.request !== 'string') continue;
            // A device scanned this code. Whatever comes of it the code is spent, so a new one shows afterwards.
            requests = [];
            const accepted = await acceptQrSignInHello(request, data.request).catch(() => null);
            if (!accepted) break;
            const { data: revealed } = await client.rpc('noticas_reveal_qr_sign_in', { p_id: request.id, p_reveal: accepted.reveal });
            if (!live(current)) return;
            if (revealed !== true) break;
            if (!await awaitAnswer(current, accepted.exchange) && live(current)) begin('show', alert.textContent);
            return;
          }
          if (alert.textContent === t.qrSignInOffline) alert.textContent = '';
        }
      } catch {
        // What the other device left waits on the server for a while, so a failed request only delays it.
      }
      await wait(POLL_MS);
    }
  }

  // Scanning the code of a signed-in device, then swapping keys with it.
  function scan(current) {
    steps.textContent = t.qrScanSteps;
    const video = /** @type {HTMLVideoElement} */ (section.querySelector('video'));
    camera = startQrCamera({
      video, status,
      read: text => {
        const code = readQrSignInCode(text);
        if (code?.kind === 'offer') return code;
        if (code?.kind === 'old') return t.scanOldCode;
        return code ? t.qrScanNeedsSignedIn : t.scanOtherCode;
      },
      found: offer => { if (live(current)) void ask(current, /** @type {import('./core.js').ScannedQrSignIn} */ (offer)); },
    });
  }

  async function ask(current, offer) {
    status.textContent = t.qrConnecting;
    alert.textContent = '';
    try {
      const { hello, keys } = await sayQrSignInHello(offer);
      const { data: asked, error } = await client.rpc('noticas_request_qr_sign_in', { p_id: offer.id, p_request: hello });
      if (!live(current)) return;
      if (error || asked !== true) return begin('scan', error ? (navigator.onLine ? t.qrSignInFailed : t.qrSignInOffline) : t.qrOfferUsed);
      const until = Date.now() + REVEAL_WAIT_MS;
      let exchange = null;
      while (!exchange && live(current) && Date.now() < until) {
        await wait(POLL_MS / 2);
        if (!live(current)) return;
        const { data } = await client.rpc('noticas_qr_sign_in_messages', { p_id: offer.id }).then(result => result, () => ({ data: null }));
        if (!live(current)) return;
        // A key that isn't the one the code committed to ends this sign-in: someone other than the device that
        // showed the code answered.
        if (typeof data?.reveal === 'string') exchange = await finishQrSignInHello(keys, data.reveal);
      }
      if (!live(current)) return;
      if (!exchange) return begin('scan', t.qrNoReply);
      if (!await awaitAnswer(current, exchange) && live(current)) begin('scan', alert.textContent);
    } catch (error) {
      if (live(current)) begin('scan', qrFailure(error, t.qrSignInFailed));
    }
  }

  // Shows the digits to compare and waits for the signed-in device to answer once the person confirmed there.
  // Returns true once the board has taken over or this page was left, false to start again with the message shown.
  async function awaitAnswer(current, exchange) {
    box.hidden = switcher.hidden = true;
    steps.textContent = t.qrCheckOnOther;
    check.textContent = exchange.check;
    check.hidden = false;
    status.textContent = t.qrCheckWaiting;
    alert.textContent = '';
    const until = Date.now() + ALLOW_WAIT_MS;
    while (live(current) && Date.now() < until) {
      await wait(POLL_MS);
      if (!live(current)) return true;
      const { data } = await client.rpc('noticas_take_qr_sign_in', { p_id: exchange.id }).then(result => result, () => ({ data: null }));
      if (!live(current)) return true;
      if (typeof data === 'string' && data) return finish(exchange, data);
    }
    if (!live(current)) return true;
    alert.textContent = t.qrNotAnswered;
    return false;
  }

  // Names the account the answer is for and waits for the person to say whether to sign in to it.
  function askAccount(email) {
    check.hidden = true;
    title.textContent = p.qrSignInAsTitle(email);
    steps.textContent = t.qrSignInAsBody;
    status.textContent = '';
    accountActions.hidden = false;
    title.focus();
    return new Promise(resolve => {
      decide = yes => {
        decide = null;
        accountActions.hidden = true;
        resolve(yes);
      };
    });
  }

  // Signs in with an answer. Returns true once the board has taken over, false to try again from this page.
  async function finish(exchange, envelope) {
    finishing = true;
    camera?.stop();
    alert.textContent = '';
    const login = createClient();
    let saved = false;
    try {
      const answer = await takeQrSignInAnswer({
        exchange, envelope, login,
        confirm: async email => {
          const yes = await askAccount(email);
          if (yes && isCurrent()) status.textContent = t.signingIn;
          return yes;
        },
      });
      if (!isCurrent()) return true;
      if ('declined' in answer) return false;
      if ('error' in answer) {
        alert.textContent = authUnavailable(answer.error) ? t.signInUnavailable : t.qrSignInFailed;
        return false;
      }
      if ('switched' in answer) {
        alert.textContent = t.qrSignInSwitched;
        return false;
      }
      const result = await openSession(answer.session, null, isCurrent, answer.key);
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
