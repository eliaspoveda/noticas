import { acceptQrSignInHello, finishQrSignInHello, readQrSignInCode, sayQrSignInHello } from './core.js';
import { canScan, scanFirst, startQrCamera } from './qr-camera.js';
import { qrFailure } from './qr-sign-in-answer.js';
import { shownQrOffers, spendQrOffers } from './qr-sign-in-offers.js';
import { qrCodeSVG } from './qr-sign-in-page.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './view.js';

const POLL_MS = 2000;
// How long the signed-in device waits to hear that the other device collected its answer before saying it hasn't.
const COLLECT_WAIT_MS = 20 * 1000;
// How long it waits for the key of a device whose code it scanned, and how long the person has to compare the
// digits and confirm. The server keeps the sign-in for three minutes from when the keys were swapped.
const REVEAL_WAIT_MS = 30 * 1000;
const CONFIRM_MS = 150 * 1000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Settings, Account, Sign in on another device. This device either scans the code the other device shows under Sign
 * in with a QR code, or shows a code for the other device to scan; phones start with the camera, computers with the
 * code. Either way both devices then show the same digits, and nothing about the account is sent until the person
 * here has seen which account it is and said the digits match.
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
        if (code?.kind === 'old') return t.scanOldCode;
        return code ? t.scanFromSignedIn : t.scanOtherCode;
      },
      found: code => { if (live(current)) void connect(/** @type {import('./core.js').ScannedQrSignIn} */ (code)); },
    });
  }

  // Swaps keys with the device whose code was scanned, so both can show the digits. Nothing about the account is
  // sent yet.
  async function connect(code) {
    const current = render(`<p class="dialog-description" role="status">${t.qrConnecting}</p>`);
    try {
      const { hello, keys } = await sayQrSignInHello(code);
      const started = await account.startQrSignIn(code.id, hello);
      if (!live(current)) return;
      if (!started) return failed(t.scanCodeUsed, scan);
      const until = Date.now() + REVEAL_WAIT_MS;
      while (live(current) && Date.now() < until) {
        const reveal = (await account.qrSignInMessages(code.id).catch(() => null))?.reveal;
        if (!live(current)) return;
        // A key that isn't the one the code committed to ends this sign-in.
        if (reveal) return confirm(await finishQrSignInHello(keys, reveal), scan);
        await wait(1000);
      }
      if (live(current)) failed(t.qrNoReply, scan);
    } catch (error) {
      if (live(current)) failed(qrFailure(error, t.qrNoReply), scan);
    }
  }

  function failed(message, again) {
    render(`
      <p class="danger-text" role="alert">${message}</p>
      <div class="dialog-actions">
        <button type="button" class="secondary-button" data-qr-cancel>${t.cancel}</button>
        <button type="button" class="primary-button" data-qr-again>${t.scanAgain}</button>
      </div>`);
    /** @type {HTMLButtonElement} */ (root.querySelector('[data-qr-cancel]')).onclick = () => done();
    const retry = /** @type {HTMLButtonElement} */ (root.querySelector('[data-qr-again]'));
    retry.onclick = () => again();
    retry.focus();
  }

  // Showing a code for the device that wants to sign in, and waiting for it to scan.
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
    /** @type {(import('./core.js').ShownQrSignIn & { expires: number })[]} */
    let offers;
    // The ID of the offer whose code is on screen, and whether the offers to show could be had this time round.
    let drawn = null, have = false;
    while (live(current)) {
      if (document.hidden) {
        status.textContent = t.qrSignInPaused;
        await wait(POLL_MS / 2);
        continue;
      }
      try {
        // The code this device already shows is shown again when the screen is reopened; a new one is offered only
        // once that one has run out or been used.
        have = false;
        ({ offers } = await shownQrOffers(account));
        have = true;
        if (!live(current)) return;
        if (drawn !== offers[0].id) {
          const svg = await qrCodeSVG(offers[0].code, t.qrSignInImage);
          if (!live(current)) return;
          drawn = offers[0].id;
          box.innerHTML = svg;
          box.removeAttribute('aria-busy');
          status.textContent = t.qrSignInWaiting;
          alert.textContent = '';
        } else if (status.textContent === t.qrSignInPaused) status.textContent = t.qrSignInWaiting;
        for (const offer of offers) {
          const sealed = (await account.qrSignInMessages(offer.id)).request;
          if (!live(current)) return;
          if (!sealed) continue;
          // An offer takes one key, so whatever came this code is spent and a new one shows unless it leads on.
          spendQrOffers();
          const accepted = await acceptQrSignInHello(offer, sealed).catch(() => null);
          if (!accepted || !await account.revealQrSignIn(offer.id, accepted.reveal)) break;
          if (!live(current)) return;
          confirm(accepted.exchange, showCode);
          return;
        }
        alert.textContent = '';
      } catch (error) {
        if (!live(current)) return;
        // Without an offer saved, a code would lead nowhere, so none shows until one is.
        if (!have) {
          drawn = null;
          box.replaceChildren();
          box.setAttribute('aria-busy', 'true');
          status.textContent = '';
        }
        alert.textContent = qrFailure(error, t.showSignInFailed);
      }
      await wait(POLL_MS);
    }
  }

  // Both devices now show the same digits, unless someone else answered the code. Names the account, asks the person
  // to compare, and only on a yes sends the sign-in; then waits to hear the other device took it. The question ends
  // by itself, so a prompt left open can't be said yes to later.
  function confirm(exchange, again) {
    const email = account.email || '';
    if (!email) return failed(t.scanSignInAgain, again);
    const current = render(`
      <h3 class="qr-confirm-title" tabindex="-1">${t.qrCheckTitle}</h3>
      <p class="qr-check-code">${e(exchange.check)}</p>
      <p class="dialog-description">${e(p.qrCheckBody(email))}</p>
      <p class="danger-text" role="alert"></p>
      <p class="dialog-description" role="status"></p>
      <div class="dialog-actions">
        <button type="button" class="secondary-button" data-qr-cancel>${t.cancel}</button>
        <button type="button" class="primary-button" data-qr-accept>${t.qrCheckYes}</button>
      </div>`);
    const alert = /** @type {HTMLElement} */ (root.querySelector('[role="alert"]'));
    const progress = /** @type {HTMLElement} */ (root.querySelector('[role="status"]'));
    const cancelButton = /** @type {HTMLButtonElement} */ (root.querySelector('[data-qr-cancel]'));
    const acceptButton = /** @type {HTMLButtonElement} */ (root.querySelector('[data-qr-accept]'));
    // Focus stays off the button that signs the other device in, so Enter alone doesn't confirm.
    /** @type {HTMLElement} */ (root.querySelector('.qr-confirm-title')).focus();
    let asked = false;
    setTimeout(() => { if (live(current) && !asked) failed(t.qrCheckExpired, again); }, CONFIRM_MS);
    cancelButton.onclick = () => again();
    acceptButton.onclick = async () => {
      if (acceptButton.disabled) return;
      if (acceptButton.dataset.again !== undefined) return again();
      asked = true;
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
      const error = await account.approveQrSignIn(exchange, email);
      if (!live(current)) return;
      if (error) return failure(error);
      progress.textContent = t.scanWaiting;
      // The answer is on its way. Wait to hear the other device took it before saying so.
      const until = Date.now() + COLLECT_WAIT_MS;
      let taken = false;
      while (live(current) && Date.now() < until) {
        try { taken = await account.qrSignInCollected(exchange); } catch { /* Keep waiting: the answer stays on the server for a while. */ }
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
