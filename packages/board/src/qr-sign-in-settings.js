import { newQrSignInOffer, openQrSignInRequest, QR_SIGN_IN_LIFETIME_MS, readQrSignInCode } from './core.js';
import { canScan, scanFirst, startQrCamera } from './qr-camera.js';
import { qrCodeSVG } from './qr-sign-in-page.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './view.js';

const POLL_MS = 2000;
// How long the signed-in device waits to hear that the other device collected its answer before saying it hasn't.
const COLLECT_WAIT_MS = 20 * 1000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Settings, Account, Sign in on another device. This device either scans the code the other device shows under Sign
 * in with a QR code, or shows a code for the other device to scan; phones start with the camera, computers with the
 * code. Either way nothing is sent until the person here says yes.
 * @param {{ dialog: HTMLDialogElement, account: any, open: (content: string) => void, done: (message?: string) => void }} options
 */
export function showSignInOtherDevice({ dialog, account, open, done }) {
  open(compactDialogHTML(t.signInOtherDevice, '<div class="qr-other-device"></div>', null, { wide: true, headerBack: true }));
  dialog.querySelector('#dialog-title').focus();
  const root = /** @type {HTMLElement} */ (dialog.querySelector('.qr-other-device'));
  let turn = 0;
  let camera = null;
  const live = current => current === turn && root.isConnected && dialog.open;
  dialog.addEventListener('close', () => { turn++; camera?.stop(); }, { once: true });

  function render(html) {
    turn++;
    camera?.stop();
    camera = null;
    root.innerHTML = html;
    return turn;
  }

  const switchButton = mode => canScan()
    ? `<button type="button" class="text-button qr-switch" data-qr-switch>${mode === 'scan' ? t.qrShowInstead : t.qrScanInstead}</button>` : '';

  function bindSwitch(mode) {
    const button = /** @type {HTMLButtonElement | null} */ (root.querySelector('[data-qr-switch]'));
    if (button) button.onclick = () => (mode === 'scan' ? showCode() : scan());
  }

  // Scanning the code of the device that wants to sign in.
  function scan() {
    const current = render(`
      <p class="dialog-description">${t.scanSignInSteps}</p>
      <video class="qr-preview" playsinline muted aria-hidden="true" hidden></video>
      <p class="dialog-description qr-scan-status" role="status"></p>
      <p class="dialog-description qr-scan-warning">${t.scanSignInWarning}</p>
      ${switchButton('scan')}`);
    bindSwitch('scan');
    camera = startQrCamera({
      video: /** @type {HTMLVideoElement} */ (root.querySelector('video')),
      status: /** @type {Element} */ (root.querySelector('[role="status"]')),
      read: text => {
        const code = readQrSignInCode(text);
        if (code?.kind === 'request') return code;
        return code ? t.scanFromSignedIn : t.scanOtherCode;
      },
      found: code => {
        if (live(current)) confirm(code, { title: t.scanConfirmTitle, accept: t.scanConfirm, cancel: t.cancel, again: scan });
      },
    });
  }

  // Showing a code for the device that wants to sign in, and waiting for it to ask.
  async function showCode() {
    const current = render(`
      <p class="dialog-description">${t.showSignInSteps}</p>
      <div class="qr-sign-in-code" aria-busy="true"></div>
      <p class="dialog-description qr-scan-status" role="status"></p>
      <p class="danger-text" role="alert"></p>
      <p class="dialog-description qr-scan-warning">${t.showSignInWarning}</p>
      ${switchButton('show')}`);
    bindSwitch('show');
    const box = /** @type {HTMLElement} */ (root.querySelector('.qr-sign-in-code'));
    const status = /** @type {HTMLElement} */ (root.querySelector('[role="status"]'));
    const alert = /** @type {HTMLElement} */ (root.querySelector('[role="alert"]'));
    /** @type {{ id: string, secret: string, code: string, expires: number }[]} */
    let offers = [];
    while (live(current)) {
      if (document.hidden) {
        status.textContent = t.qrSignInPaused;
        await wait(POLL_MS / 2);
        continue;
      }
      try {
        if (!offers.length || Date.now() >= offers[0].expires) {
          const offer = { ...newQrSignInOffer(), expires: Date.now() + QR_SIGN_IN_LIFETIME_MS };
          await account.offerQrSignIn(offer.id);
          const svg = await qrCodeSVG(offer.code, t.qrSignInImage);
          if (!live(current)) return;
          // An offer lasts a minute past its code, for a scan made just before the code changed.
          offers = [offer, ...offers.filter(old => old.expires + 60 * 1000 > Date.now())].slice(0, 2);
          box.innerHTML = svg;
          box.removeAttribute('aria-busy');
          status.textContent = t.qrSignInWaiting;
          alert.textContent = '';
        } else if (status.textContent === t.qrSignInPaused) status.textContent = t.qrSignInWaiting;
        for (const offer of offers) {
          const sealed = await account.qrSignInRequest(offer.id);
          if (!live(current)) return;
          if (!sealed) continue;
          const request = await openQrSignInRequest(offer, sealed).catch(() => null);
          if (!request) continue;
          confirm(request, {
            title: p.allowSignInTitle(request.device), accept: t.allowSignIn, cancel: t.dontAllowSignIn, again: showCode,
            body: t.allowSignInBody,
          });
          return;
        }
      } catch {
        if (!live(current)) return;
        // Without an offer saved, a code would lead nowhere, so none shows until one is.
        if (!offers.length) {
          box.replaceChildren();
          box.setAttribute('aria-busy', 'true');
          status.textContent = '';
        }
        alert.textContent = navigator.onLine ? t.showSignInFailed : t.qrSignInOffline;
      }
      await wait(POLL_MS);
    }
  }

  // Asks before sending anything, then sends, then waits to hear the other device took it.
  function confirm(code, { title, body = t.scanConfirmBody, accept, cancel, again }) {
    const current = render(`
      <h3 class="qr-confirm-title">${e(title)}</h3>
      <p class="dialog-description">${body}</p>
      <p class="danger-text" role="alert"></p>
      <p class="dialog-description" role="status"></p>
      <div class="dialog-actions">
        <button type="button" class="secondary-button" data-qr-cancel>${cancel}</button>
        <button type="button" class="primary-button" data-qr-accept>${accept}</button>
      </div>`);
    const alert = /** @type {HTMLElement} */ (root.querySelector('[role="alert"]'));
    const progress = /** @type {HTMLElement} */ (root.querySelector('[role="status"]'));
    const cancelButton = /** @type {HTMLButtonElement} */ (root.querySelector('[data-qr-cancel]'));
    const acceptButton = /** @type {HTMLButtonElement} */ (root.querySelector('[data-qr-accept]'));
    acceptButton.focus();
    cancelButton.onclick = () => again();
    acceptButton.onclick = async () => {
      if (acceptButton.disabled) return;
      if (acceptButton.dataset.again !== undefined) return again();
      acceptButton.disabled = cancelButton.disabled = true;
      acceptButton.textContent = t.scanSending;
      alert.textContent = '';
      const failure = message => {
        progress.textContent = '';
        alert.textContent = message;
        acceptButton.disabled = cancelButton.disabled = false;
        acceptButton.textContent = t.scanAgain;
        acceptButton.dataset.again = '';
        cancelButton.textContent = t.cancel;
        cancelButton.onclick = () => done();
        acceptButton.focus();
      };
      const error = await account.approveQrSignIn(code);
      if (!live(current)) return;
      if (error) return failure(error);
      progress.textContent = t.scanWaiting;
      // The answer is on its way. Wait to hear the other device took it, so "Signed in" is true when shown.
      const until = Date.now() + COLLECT_WAIT_MS;
      let taken = false;
      while (live(current) && Date.now() < until) {
        try { taken = await account.qrSignInCollected(code); } catch { /* Keep waiting: the answer stays on the server for a while. */ }
        if (taken || !live(current)) break;
        await wait(1000);
      }
      if (!live(current)) return;
      if (!taken) return failure(t.scanNotCollected);
      render(`
        <div class="recovery-saved just-saved" role="status">
          <span class="recovery-saved-mark">${icon('check')}</span>
          <div class="recovery-saved-copy"><p class="recovery-saved-title">${t.scanDone}</p></div>
        </div>
        <div class="dialog-actions"><button type="button" class="primary-button" data-qr-done>${t.done}</button></div>`);
      const finished = /** @type {HTMLButtonElement} */ (root.querySelector('[data-qr-done]'));
      finished.onclick = () => done(t.scanDone);
      finished.focus();
    };
  }

  if (scanFirst()) scan();
  else void showCode();
}
