import { serializeBackup, STORAGE_CONFLICT, workspaceDifferences, workspaceUpdatedAt } from './core.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { button, compactDialogHTML } from './view.js';
import { isAndroid } from './platform.js';

export { workspaceDifferences };

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').RecoveryCopy} RecoveryCopy
 * @typedef {import('./board-store.js').Sync} Sync
 * @typedef {import('../../core/src/workspace-merge.js').Issue} MergeIssue
 * @typedef {import('../../core/src/workspace-merge.js').Choice} MergeChoice
 * @typedef {ReturnType<typeof workspaceDifferences>[number]} WorkspaceDiff
 * @typedef {(backup: string, suffix: string) => Promise<number | void>} DownloadBackup
 * @typedef {(html: string) => void} OpenDialog
 */

/** @param {Workspace} workspace */
export function workspaceCount(workspace) {
  const categories = workspace.categories.length;
  const tasks = workspace.categories.reduce(
    (total, category) => total + category.lists.reduce((n, list) => n + (list.sharedId ? 0 : list.tasks.length), 0),
    0,
  );
  return `${categories} ${categories === 1 ? 'category' : 'categories'}, ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;
}

/** @param {number | null | undefined} ms */
function formatDate(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleString(undefined, sameYear
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const MAX_DIFF_ITEMS = 30;

/**
 * @param {Workspace} workspace
 * @param {Workspace} cloudWorkspace
 * @param {number | null | undefined} deviceUpdatedAt
 * @param {number | null | undefined} cloudUpdatedAt
 */
function summaryStrip(workspace, cloudWorkspace, deviceUpdatedAt, cloudUpdatedAt) {
  const devDate = formatDate(deviceUpdatedAt ?? workspaceUpdatedAt(workspace));
  const cldDate = formatDate(cloudUpdatedAt ?? workspaceUpdatedAt(cloudWorkspace));
  return `<div class="sync-summary">
    <div class="sync-summary-side">
      <strong>This device</strong>
      ${devDate ? `<small class="sync-summary-date">${e(devDate)}</small>` : ''}
      <small>${e(workspaceCount(workspace))}</small>
    </div>
    <div class="sync-summary-side">
      <strong>Cloud</strong>
      ${cldDate ? `<small class="sync-summary-date">${e(cldDate)}</small>` : ''}
      <small>${e(workspaceCount(cloudWorkspace))}</small>
    </div>
  </div>`;
}

function pickAllBar() {
  return `<div class="sync-pick-all">
    <span>Keep all from:</span>
    <button type="button" class="text-button" data-pick-all="device">This device</button>
    <button type="button" class="text-button" data-pick-all="cloud">Cloud</button>
  </div>`;
}

/** @param {WorkspaceDiff[]} diffs */
function diffChoices(diffs) {
  return `<section class="sync-diff" aria-label="Differences">
    <h3 class="sync-diff-heading">Differences (${diffs.length})</h3>
    ${diffs.map(({ title, context, device, cloud }, i) => {
      const group = `sync-change-${i}`;
      return `<fieldset class="sync-change">
        <legend>${e(title)} <small>· ${e(context)}</small></legend>
        <div class="sync-change-options">${[['device', 'This device', device], ['cloud', 'Cloud', cloud]].map(([side, label, value]) => `
          <label><span class="sync-change-side"><input type="radio" name="${group}" value="${side}" required><span>${label}</span></span>
            <span class="sync-change-value">${e(value || 'Empty')}</span>
          </label>`).join('')}</div>
      </fieldset>`;
    }).join('')}
  </section>`;
}

/** @param {WorkspaceDiff[]} diffs */
function diffPreview(diffs) {
  if (!diffs.length) {
    return '<p class="dialog-description">Both copies have the same categories, lists and items (only order or recently deleted items differ).</p>';
  }
  const shown = diffs.slice(0, MAX_DIFF_ITEMS);
  const more = diffs.length > MAX_DIFF_ITEMS
    ? `<p class="dialog-description">Showing ${MAX_DIFF_ITEMS} of ${diffs.length} differences. Export both copies to compare everything.</p>` : '';
  return `<section class="sync-diff" aria-label="Differences">
    <h3 class="sync-diff-heading">Differences (${diffs.length})</h3>
    ${shown.map(({ title, context, device, cloud }) => `<div class="sync-diff-item">
      <div class="sync-diff-title">${e(title)} <small>· ${e(context)}</small></div>
      <div class="sync-change-options">
        <div class="sync-diff-side"><span class="sync-change-side">This device</span><span class="sync-change-value">${e(device)}</span></div>
        <div class="sync-diff-side"><span class="sync-change-side">Cloud</span><span class="sync-change-value">${e(cloud)}</span></div>
      </div>
    </div>`).join('')}
    ${more}
  </section>`;
}

/** @param {MergeIssue[]} issues */
function reviewChanges(issues) {
  return `<div class="sync-changes">${issues.map(({ title, field, device, cloud }, i) => {
    const group = `sync-change-${i}`;
    const combine = field === 'Details';
    return `<fieldset class="sync-change">
      <legend>${e(title)} · ${e(field)}</legend>
      <div class="sync-change-options">${[['device', 'This device', device], ['cloud', 'Cloud', cloud]].map(([side, label, value]) => `
        <label><span class="sync-change-side"><input type="radio" name="${group}" value="${side}" required><span>${label}</span></span>
          <span class="sync-change-value">${e(value || 'Empty')}</span>
        </label>`).join('')}</div>
      ${combine ? `<label class="sync-combine"><input type="radio" name="${group}" value="combine"> Write a combined version</label>
        <textarea name="${group}-text" aria-label="Combined details for ${e(title)}" maxlength="10000" disabled hidden></textarea>` : ''}
    </fieldset>`;
  }).join('')}</div>`;
}

/**
 * @param {HTMLDialogElement} dialog
 * @param {HTMLElement} control
 * @param {(panel: Element) => void} restore
 */
function returnToPanel(dialog, control, restore) {
  const panel = dialog.firstElementChild;
  const body = panel?.querySelector('.compact-dialog-body');
  const scrollTop = body?.scrollTop ?? 0;
  return () => {
    if (!panel) return;
    restore(panel);
    if (body) body.scrollTop = scrollTop;
    const focus = /** @type {HTMLElement | null} */ (control.isConnected ? control
      : panel.querySelector('[data-remove-recovery]') || panel.querySelector('#dialog-title'));
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  };
}

// What a recovery copy is a copy of: one side of a choice between two workspaces, or a shared list.
/** @param {Pick<RecoveryCopy, 'side' | 'name'>} recovery */
const recoveryName = ({ side, name }) => side === 'list' ? `Shared list “${name || 'List'}”` : side === 'cloud' ? 'Cloud copy' : 'Device copy';
/** @param {Pick<RecoveryCopy, 'reason'>} recovery */
const recoveryReason = ({ reason }) => (reason && /** @type {Record<string, string>} */ (t.recoveryReasons)[reason]) || '';

/**
 * @param {{ sync: { removeRecovery: (id: string) => Promise<void> | void }, recovery: RecoveryCopy, trigger: HTMLElement, dialog: HTMLDialogElement, open: OpenDialog, back: () => void, notify?: (message: string) => void }} options
 */
function confirmRecoveryRemoval({ sync, recovery, trigger, dialog, open, back, notify }) {
  const copy = recoveryName(recovery);
  const savedAt = new Date(recovery.savedAt).toLocaleString();
  open(compactDialogHTML('Remove recovery copy?', `
    <p class="dialog-description">${e(copy)} · ${e(savedAt)}</p>
    <p class="dialog-description">This removes the recovery copy from this device.</p>
    <p class="danger-text" role="alert" hidden></p>`, `
    <button type="button" class="danger-button" id="confirm-remove-recovery">Remove</button>`, { headerBack: true }));
  const backButton = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('[data-action="dialog.back"]'));
  if (backButton) backButton.onclick = back;
  /** @type {HTMLElement | null} */ (dialog.querySelector('#dialog-title'))?.focus();

  const confirmButton = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-remove-recovery'));
  if (confirmButton) confirmButton.onclick = async () => {
    try {
      await sync.removeRecovery(recovery.id);
    } catch {
      const error = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
      if (error) {
        error.hidden = false;
        error.textContent = 'Couldn’t remove the recovery copy. Try again.';
      }
      return;
    }
    trigger.closest('.sync-copy')?.remove();
    back();
    notify?.(t.recoveryRemoved);
  };
}

/**
 * @param {{ recovery: RecoveryCopy, email?: string, dialog: HTMLDialogElement, open: OpenDialog, back: () => void, restoreWorkspace: (recovery: RecoveryCopy) => string | void }} options
 */
function confirmRecoveryRestore({ recovery, email, dialog, open, back, restoreWorkspace }) {
  const copy = recoveryName(recovery);
  const savedAt = new Date(recovery.savedAt).toLocaleString();
  open(compactDialogHTML(t.recoveryRestoreTitle, `
    <p class="dialog-description">${e(copy)} · ${e(savedAt)}</p>
    <div class="restore-warning">
      <strong>${t.restoreWarning}</strong>
      <p>${e(t.restoreDetail(t.restoreTarget(email)))}</p>
    </div>
    <p class="danger-text" role="alert" hidden></p>`, `
    <button type="button" class="danger-button" id="confirm-restore-recovery">${t.recoveryRestoreButton}</button>`, { headerBack: true }));
  const backButton = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('[data-action="dialog.back"]'));
  if (backButton) backButton.onclick = back;
  /** @type {HTMLElement | null} */ (dialog.querySelector('#dialog-title'))?.focus();

  const confirmButton = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-restore-recovery'));
  if (confirmButton) confirmButton.onclick = () => {
    const problem = restoreWorkspace(recovery);
    if (!problem) return;
    const error = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
    if (error) {
      error.hidden = false;
      error.textContent = problem;
    }
  };
}

/**
 * @param {{ sync: Sync, workspace: Workspace, dialog: HTMLDialogElement, open: OpenDialog, close: () => void, download: DownloadBackup, resolved?: () => void }} options
 */
export function showSyncDialog(options) {
  const { sync, workspace, dialog, open, close, download, resolved } = options;
  const { label, mode, error } = sync.status;
  const detail = mode === 'reload' ? `${sync.status.detail} ${isAndroid ? t.reopenToRetry : t.reloadToRetry}` : sync.status.detail;
  const conflict = sync.conflict;
  const review = conflict?.issues;
  const diffs = conflict && !review ? workspaceDifferences(workspace, conflict.workspace) : [];
  const pickableDiffs = Boolean(conflict && !review && !conflict.limit && diffs.length > 0 && diffs.length <= MAX_DIFF_ITEMS);
  const perItem = Boolean(review || pickableDiffs);
  let controls = '';
  let primary = '<button type="button" class="primary-button" id="sync-retry">Check sync</button>';

  if (conflict) {
    const description = review
      ? 'Pick which version to keep for each conflict. Everything else merges automatically.'
      : conflict.older
        ? 'The cloud has an older copy than this device has already synced (for example, after a server backup restore). Usually you should keep this device’s copy.'
      : pickableDiffs
        ? 'This device and the cloud couldn’t be merged automatically. Choose what to keep for each difference.'
      : `${conflict.limit ? '' : conflict.first
        ? 'This device and the cloud already have workspaces.'
        : conflict.complex ? 'Some changes depend on each other and need to be kept together.'
          : 'This device and the cloud changed before Noticas could establish a shared version.'} Choose which workspace to keep.`;
    controls = `<p class="dialog-description">${description}</p>
      ${summaryStrip(workspace, conflict.workspace, sync.updatedAt, conflict.updatedAt)}
      ${perItem ? pickAllBar() : ''}
      ${review ? reviewChanges(review) : pickableDiffs ? diffChoices(diffs) : diffPreview(diffs)}
      <details class="sync-more">
        <summary>Backup &amp; recovery copies</summary>
        <p class="dialog-description">Original versions are saved as recovery copies on this device for 30 days.</p>
        <div class="sync-more-actions">
          <button type="button" id="sync-export-device" class="text-button">Export device copy</button>
          <button type="button" id="sync-export-cloud" class="text-button">Export cloud copy</button>
        </div>
      </details>`;
    primary = perItem ? '<button type="submit" class="primary-button">Apply changes</button>'
      : `<button type="button" id="sync-use-device" class="secondary-button">Use this device</button>
      <button type="button" id="sync-use-cloud" class="secondary-button">Use cloud workspace</button>`;
  }

  const content = `
    ${detail ? `<p class="dialog-description">${e(detail)}</p>` : ''}
    ${error ? `<p class="dialog-description"><small>${t.browserError}: ${e(error)}</small></p>` : ''}
    ${controls}
    <p class="danger-text" id="sync-error" role="alert" hidden></p>`;
  const actions = button('dialog.close', t.cancel, null, 'secondary-button') + primary;
  const title = perItem ? t.reviewChanges : conflict ? 'Choose a workspace' : label;
  open(compactDialogHTML(title, content, actions, conflict
    ? { fullscreen: true, headerClose: true, form: perItem }
    : { wide: true, form: perItem }));
  /** @type {HTMLElement | null} */ (dialog.querySelector('#dialog-title'))?.focus();

  /** @param {string} message */
  function showError(message) {
    const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('#sync-error'));
    if (!alert) return;
    alert.hidden = false;
    alert.textContent = message;
  }
  const form = dialog.querySelector('form');
  if (form) dialog.addEventListener('close', () => form.remove(), { once: true });
  const retry = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#sync-retry'));
  if (retry) retry.onclick = () => { close(); sync.wake(); };

  if (conflict) {
    const exportDevice = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#sync-export-device'));
    if (exportDevice) exportDevice.onclick = () => downloadCopy(download, serializeBackup(workspace), 'device', showError);
    const exportCloud = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#sync-export-cloud'));
    if (exportCloud) exportCloud.onclick = () => downloadCopy(download, serializeBackup(conflict.workspace), 'cloud', showError);
    if (perItem && form) {
      for (const pickBtn of /** @type {NodeListOf<HTMLButtonElement>} */ (dialog.querySelectorAll('[data-pick-all]'))) {
        pickBtn.onclick = () => {
          const side = pickBtn.dataset.pickAll;
          for (const radio of /** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll(`input[type="radio"][value="${side}"]`))) {
            radio.checked = true;
            radio.dispatchEvent(new Event('change', { bubbles: true }));
          }
        };
      }
      form.onchange = ({ target }) => {
        if (!(target instanceof HTMLInputElement) || target.type !== 'radio') return;
        const textarea = form.elements.namedItem(`${target.name}-text`);
        if (!(textarea instanceof HTMLTextAreaElement)) return;
        textarea.hidden = textarea.disabled = target.value !== 'combine';
        if (!textarea.disabled) textarea.focus();
      };
      form.onsubmit = event => {
        event.preventDefault();
        const fields = new FormData(form);
        const list = review ?? diffs;
        /** @type {Map<string, MergeChoice>} */
        const choices = new Map(list.map(({ id }, i) => {
          const group = `sync-change-${i}`;
          const choice = fields.get(group);
          /** @type {MergeChoice} */
          const value = choice === 'combine'
            ? { text: String(fields.get(`${group}-text`) ?? '').trim() }
            : choice === 'cloud' ? 'cloud' : 'device';
          return /** @type {[string, MergeChoice]} */ ([id, value]);
        }));
        try {
          const result = review
            ? sync.resolveMerge(choices, conflict)
            : sync.resolveDiffs(/** @type {Map<string, 'device' | 'cloud'>} */ (choices), conflict);
          if (result === 'review') showSyncDialog(options);
          else if (result) { close(); resolved?.(); }
          else showError(resolveError(sync));
        } catch (error) { showError(error instanceof Error ? error.message : String(error)); }
      };
    } else for (const choice of /** @type {const} */ (['device', 'cloud'])) {
      const choiceBtn = /** @type {HTMLButtonElement | null} */ (dialog.querySelector(`#sync-use-${choice}`));
      if (choiceBtn) choiceBtn.onclick = () => {
        try {
          if (sync.resolve(choice, conflict)) { close(); resolved?.(); }
          else showError(resolveError(sync));
        } catch (error) { showError(error instanceof Error ? error.message : String(error)); }
      };
    }
  }
}

// `download` saves a copy with its pictures and resolves to how many of them it couldn't get, which is said.
/**
 * @param {DownloadBackup} download
 * @param {string} backup
 * @param {string} suffix
 * @param {(message: string) => void} say
 */
async function downloadCopy(download, backup, suffix, say) {
  try {
    const missing = await download(backup, suffix);
    if (missing) say(p.backupImagesMissing(missing, { offline: globalThis.navigator?.onLine === false }));
  } catch { say(t.backupExportFailed); }
}

// Another tab's save is taken up once this dialog closes, so only its own changes need reviewing again.
/** @param {Sync} sync */
function resolveError(sync) {
  return sync.error && sync.error !== STORAGE_CONFLICT ? sync.error : 'The workspace changed. Close this dialog and review the changes again.';
}

// A copy of a shared list goes back onto the board as a list of the person's own; the other copies are whole
// workspaces, which can be restored directly (replacing everything) or downloaded as a backup file.
/**
 * @param {{
 *   sync: { recoveries: () => RecoveryCopy[], removeRecovery: (id: string) => Promise<void> | void },
 *   dialog: HTMLDialogElement,
 *   open: OpenDialog,
 *   confirm: OpenDialog,
 *   restore: (panel: Element) => void,
 *   download: DownloadBackup,
 *   addList?: (recovery: RecoveryCopy) => Promise<string | void>,
 *   restoreWorkspace?: (recovery: RecoveryCopy) => string | void,
 *   email?: string,
 *   notify?: (message: string) => void,
 * }} options
 */
export function showRecoveryCopies({ sync, dialog, open, confirm, restore, download, addList, restoreWorkspace, email, notify }) {
  const recoveries = sync.recoveries();
  const lists = recoveries.some(recovery => recovery.side === 'list');
  const workspaces = recoveries.some(recovery => recovery.side !== 'list');
  const content = recoveries.length ? `<section class="sync-recoveries" aria-label="${t.recoveryCopies}">
      ${lists ? `<p class="dialog-description">${t.recoveryListHelp}</p>` : ''}
      ${workspaces ? `<p class="dialog-description">${lists ? t.recoveryWorkspaceHelpToo : t.recoveryWorkspaceHelp}</p>` : ''}
      <p class="danger-text" role="alert" hidden></p>
      ${recoveries.map((recovery, i) => {
        const reason = recoveryReason(recovery);
        return `<div class="sync-copy"><div>
        <strong>${e(recoveryName(recovery))}</strong>
        ${reason ? `<small>${e(reason)}</small>` : ''}
        <small>${e(new Date(recovery.savedAt).toLocaleString())}</small></div>
        <span class="sync-copy-actions">
          ${recovery.side === 'list' && addList ? `<button type="button" class="text-button" data-add-recovery="${i}">${t.recoveryAddList}</button>` : ''}
          ${recovery.side !== 'list' && restoreWorkspace ? `<button type="button" class="text-button" data-restore-recovery="${i}">${t.restore}</button>` : ''}
          <button type="button" class="text-button" data-recovery="${i}">Download</button>
          <button type="button" class="text-button" data-remove-recovery="${i}">Remove</button>
        </span>
      </div>`;
      }).join('')}
    </section>`
    : '<p class="dialog-description">There are no recovery copies on this device.</p>';
  open(compactDialogHTML(t.recoveryCopies, content, null, { wide: true, headerBack: true }));
  /** @type {HTMLElement | null} */ (dialog.querySelector('#dialog-title'))?.focus();
  for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (dialog.querySelectorAll('[data-recovery]'))) {
    button.onclick = () => downloadCopy(download, recoveries[Number(button.dataset.recovery)].backup, 'recovery', message => {
      const error = /** @type {HTMLElement | null} */ (dialog.querySelector('.sync-recoveries [role="alert"]'));
      if (!error) return;
      error.textContent = message;
      error.hidden = false;
    });
  }
  for (const trigger of /** @type {NodeListOf<HTMLButtonElement>} */ (dialog.querySelectorAll('[data-restore-recovery]'))) {
    const recovery = recoveries[Number(trigger.dataset.restoreRecovery)];
    if (restoreWorkspace) {
      trigger.onclick = () => confirmRecoveryRestore({ recovery, email, dialog, open: confirm, back: returnToPanel(dialog, trigger, restore), restoreWorkspace });
    }
  }
  for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (dialog.querySelectorAll('[data-add-recovery]'))) {
    if (!addList) continue;
    button.onclick = async () => {
      const error = /** @type {HTMLElement | null} */ (dialog.querySelector('.sync-recoveries [role="alert"]'));
      if (error) error.hidden = true;
      button.disabled = true;
      // The list is on the board before its copy is let go of, so a failure between the two leaves both.
      const problem = await addList(recoveries[Number(button.dataset.addRecovery)]);
      if (!problem) return;
      button.disabled = false;
      if (error) {
        error.textContent = problem;
        error.hidden = false;
      }
    };
  }
  for (const trigger of /** @type {NodeListOf<HTMLButtonElement>} */ (dialog.querySelectorAll('[data-remove-recovery]'))) {
    const recovery = recoveries[Number(trigger.dataset.removeRecovery)];
    trigger.onclick = () => confirmRecoveryRemoval({ sync, recovery, trigger, dialog, open: confirm, back: returnToPanel(dialog, trigger, restore), notify });
  }
}
