import { pairingLifetime, newPairingRequest, pairingLink, pairingRpc } from './pairing.js';
import { copy as t } from './text.js';
import { button, compactDialogHTML } from './view.js';

const unavailable = 'This pairing code has expired or been replaced. Open a new code on the browser you want to add.';

function whileOpen(dialog) {
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  return controller.signal;
}

export async function showPairingCode({ client, sync, dialog, open, close, announce }) {
  const content = `
    <p class="dialog-description">Scan this code with your phone’s camera. Open the link in a browser where you use Noticas and approve this browser. The code expires in five minutes.</p>
    <div class="pairing-code" hidden></div>
    <p id="pairing-status" class="dialog-description" role="status">Creating a pairing code…</p>`;
  open(compactDialogHTML('Add this browser', content, button('dialog.close', t.cancel, null, 'secondary-button')));
  dialog.querySelector('#dialog-title').focus();
  const signal = whileOpen(dialog);
  const status = dialog.querySelector('#pairing-status');
  const container = dialog.querySelector('.pairing-code');
  const request = newPairingRequest();
  const args = { id: request.id };
  let started = false;

  try {
    const { default: qrcode } = await import('./qrcode.js');
    signal.throwIfAborted();
    started = true;
    await pairingRpc(client, 'start', args);
    if (signal.aborted || !dialog.open) return;

    const qr = qrcode(0, 'M');
    qr.addData(pairingLink(request));
    qr.make();
    const image = document.createElement('img');
    image.src = qr.createDataURL(5, 20);
    image.alt = 'QR code to add this browser';
    container.append(image);
    container.hidden = false;
    status.textContent = 'Waiting for approval…';

    const expires = performance.now() + pairingLifetime;
    while (!signal.aborted && dialog.open && performance.now() < expires) {
      const [pending] = await pairingRpc(client, 'get', args, signal);
      if (!pending) break;
      if (pending.envelope && await sync.acceptPairing(request, pending.envelope, signal)) {
        if (!signal.aborted && dialog.open) {
          close();
          announce('This browser is connected to sync.');
        }
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1800));
    }
    status.textContent = unavailable;
  } catch (error) {
    if (!signal.aborted) status.textContent = error.message || 'Couldn’t pair this browser. Try a new code or use your recovery key.';
  } finally {
    container.replaceChildren();
    container.hidden = true;
    if (started) await pairingRpc(client, 'finish', args).catch(() => {});
  }
}

export async function showPairingApproval({ client, sync, request, dialog, open }) {
  const content = `
    <p id="pairing-status" class="dialog-description" role="status">Checking the pairing code…</p>
    <div id="pairing-approval" hidden>
      <p class="dialog-description">Approve only if you just scanned the code on the browser you want to add.</p>
      <div id="pairing-recovery" hidden>
        <p class="dialog-description">Enter your recovery key once to enable pairing from this browser.</p>
        <label class="field-label" for="pairing-recovery-key">Recovery key</label>
        <input id="pairing-recovery-key" name="recoveryKey" type="password" spellcheck="false" autocapitalize="off" autocomplete="off">
      </div>
    </div>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button id="pairing-approve" type="submit" class="primary-button" hidden>Approve browser</button>`;
  open(compactDialogHTML('Approve a browser', content, actions, { form: true }));
  dialog.querySelector('#dialog-title').focus();
  const signal = whileOpen(dialog);
  const status = dialog.querySelector('#pairing-status');
  const approval = dialog.querySelector('#pairing-approval');
  const approve = dialog.querySelector('#pairing-approve');
  const dismiss = dialog.querySelector('[data-action="dialog.close"]');
  const form = approve.form;
  const field = form.elements.recoveryKey;
  dialog.addEventListener('close', () => form.remove(), { once: true });

  form.onsubmit = async event => {
    event.preventDefault();
    if (approve.hidden || approve.disabled) return;
    approve.disabled = true;
    status.textContent = 'Approving browser…';
    try {
      const response = await sync.pairingAnswer(request, field.value, signal);
      signal.throwIfAborted();
      const approved = await pairingRpc(client, 'approve', { id: request.id, response }, signal);
      if (signal.aborted || !dialog.open) return;
      approval.hidden = true;
      approve.hidden = true;
      status.textContent = approved ? 'Browser approved. Return to that browser to finish.' : unavailable;
      if (approved) dismiss.textContent = t.done;
      dismiss.focus();
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      field.value = '';
      approve.disabled = false;
    }
  };

  try {
    const [pending] = await pairingRpc(client, 'get', { id: request.id }, signal);
    if (signal.aborted || !dialog.open) return;
    if (!pending || pending.envelope) { status.textContent = unavailable; return; }
    const needsRecovery = !await sync.canApprovePairing();
    if (signal.aborted || !dialog.open) return;
    dialog.querySelector('#pairing-recovery').hidden = !needsRecovery;
    field.required = needsRecovery;
    status.textContent = '';
    approval.hidden = false;
    approve.hidden = false;
  } catch (error) {
    if (!signal.aborted) status.textContent = error.message;
  }
}
