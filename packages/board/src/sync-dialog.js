import { itemName, taskCount, serializeBackup, STORAGE_CONFLICT } from './core.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { button, compactDialogHTML } from './view.js';
import { isAndroid } from './platform.js';

function count(workspace) {
  const categories = workspace.categories.length;
  const tasks = workspace.categories.reduce((total, category) => total + taskCount(category), 0);
  return `${categories} ${categories === 1 ? 'category' : 'categories'}, ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;
}

const MAX_DIFF_ITEMS = 30;
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const withoutNext = reminder => {
  if (!reminder) return null;
  const { next: _, ...rest } = reminder;
  return rest;
};
const describeReminder = reminder => !reminder ? 'No reminder'
  : [reminder.date, reminder.time, reminder.repeat && `repeats every ${reminder.repeat.every} ${reminder.repeat.unit}`].filter(Boolean).join(' ');
const describeImages = images => !images?.length ? 'No images' : images.length === 1 ? '1 image' : `${images.length} images`;
const imageIds = images => (images ?? []).map(image => image.id);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function describeCategory(category) {
  const lists = category.lists.length;
  if (!lists) return 'Empty category';
  const tasks = taskCount(category);
  return `${plural(lists, 'list', 'lists')}, ${plural(tasks, 'item', 'items')}`;
}

function describeList(list) {
  if (list.sharedId !== undefined) return 'Shared list';
  const notes = list.tasks.filter(item => item.kind === 'note').length;
  const tasks = list.tasks.length - notes;
  if (!tasks && !notes) return 'Empty list';
  return [tasks && plural(tasks, 'task', 'tasks'), notes && plural(notes, 'note', 'notes')].filter(Boolean).join(', ');
}

function describeItem(task) {
  const parts = [];
  if (task.title) parts.push(task.title);
  if (task.details) parts.push(task.details);
  if (task.done) parts.push('Completed');
  if (task.reminder) parts.push(`Reminder: ${describeReminder(task.reminder)}`);
  if (task.images?.length) parts.push(describeImages(task.images));
  return parts.join('\n') || 'Empty';
}

function indexForDiff(workspace) {
  const categories = new Map();
  const lists = new Map();
  const tasks = new Map();
  for (const category of workspace?.categories ?? []) {
    categories.set(category.id, category);
    for (const list of category.lists) {
      lists.set(list.id, { list, category });
      if (list.sharedId !== undefined) continue;
      for (const task of list.tasks) tasks.set(task.id, { task, list, category });
    }
  }
  return { categories, lists, tasks };
}

/**
 * Human-readable differences between the device and cloud workspaces when a whole-workspace choice is required.
 * @returns {{ title: string, context: string, device: string, cloud: string }[]}
 */
export function workspaceDifferences(deviceWorkspace, cloudWorkspace) {
  const device = indexForDiff(deviceWorkspace);
  const cloud = indexForDiff(cloudWorkspace);
  const diffs = [];

  for (const id of new Set([...device.categories.keys(), ...cloud.categories.keys()])) {
    const dev = device.categories.get(id);
    const cld = cloud.categories.get(id);
    if (dev && !cld) diffs.push({ title: dev.name, context: 'Category', device: describeCategory(dev), cloud: 'Not in cloud' });
    else if (!dev && cld) diffs.push({ title: cld.name, context: 'Category', device: 'Not on this device', cloud: describeCategory(cld) });
    else if (dev.name !== cld.name) diffs.push({ title: dev.name, context: 'Category · Name', device: dev.name, cloud: cld.name });
  }

  for (const id of new Set([...device.lists.keys(), ...cloud.lists.keys()])) {
    const dev = device.lists.get(id);
    const cld = cloud.lists.get(id);
    if (dev && !cld) {
      if (!cloud.categories.has(dev.category.id)) continue;
      diffs.push({ title: dev.list.name, context: `${dev.category.name} · List`, device: describeList(dev.list), cloud: 'Not in cloud' });
    } else if (!dev && cld) {
      if (!device.categories.has(cld.category.id)) continue;
      diffs.push({ title: cld.list.name, context: `${cld.category.name} · List`, device: 'Not on this device', cloud: describeList(cld.list) });
    } else {
      const devParts = [];
      const cldParts = [];
      if (dev.list.name !== cld.list.name) { devParts.push(`Name: ${dev.list.name}`); cldParts.push(`Name: ${cld.list.name}`); }
      if (dev.category.id !== cld.category.id) { devParts.push(`Category: ${dev.category.name}`); cldParts.push(`Category: ${cld.category.name}`); }
      if (devParts.length) diffs.push({ title: dev.list.name, context: `${dev.category.name} · List`, device: devParts.join('\n'), cloud: cldParts.join('\n') });
    }
  }

  for (const id of new Set([...device.tasks.keys(), ...cloud.tasks.keys()])) {
    const dev = device.tasks.get(id);
    const cld = cloud.tasks.get(id);
    if (dev && !cld) {
      if (!cloud.lists.has(dev.list.id)) continue;
      diffs.push({ title: itemName(dev.task), context: `${dev.category.name} › ${dev.list.name}`, device: describeItem(dev.task), cloud: 'Not in cloud' });
    } else if (!dev && cld) {
      if (!device.lists.has(cld.list.id)) continue;
      diffs.push({ title: itemName(cld.task), context: `${cld.category.name} › ${cld.list.name}`, device: 'Not on this device', cloud: describeItem(cld.task) });
    } else {
      const devParts = [];
      const cldParts = [];
      if (dev.list.id !== cld.list.id) {
        devParts.push(`List: ${dev.category.name} › ${dev.list.name}`);
        cldParts.push(`List: ${cld.category.name} › ${cld.list.name}`);
      }
      if ((dev.task.kind === 'note') !== (cld.task.kind === 'note')) {
        devParts.push(dev.task.kind === 'note' ? 'Note' : 'Task');
        cldParts.push(cld.task.kind === 'note' ? 'Note' : 'Task');
      }
      if ((dev.task.title ?? '') !== (cld.task.title ?? '')) {
        devParts.push(`Title: ${dev.task.title || 'Empty'}`);
        cldParts.push(`Title: ${cld.task.title || 'Empty'}`);
      }
      if ((dev.task.details ?? '') !== (cld.task.details ?? '')) {
        devParts.push(`Details: ${dev.task.details || 'Empty'}`);
        cldParts.push(`Details: ${cld.task.details || 'Empty'}`);
      }
      if (Boolean(dev.task.done) !== Boolean(cld.task.done)) {
        devParts.push(dev.task.done ? 'Completed' : 'Open');
        cldParts.push(cld.task.done ? 'Completed' : 'Open');
      }
      if (!same(withoutNext(dev.task.reminder), withoutNext(cld.task.reminder))) {
        devParts.push(`Reminder: ${describeReminder(dev.task.reminder)}`);
        cldParts.push(`Reminder: ${describeReminder(cld.task.reminder)}`);
      }
      if (!same(imageIds(dev.task.images), imageIds(cld.task.images))) {
        devParts.push(describeImages(dev.task.images));
        cldParts.push(describeImages(cld.task.images));
      }
      if ((dev.task.parentId ?? null) !== (cld.task.parentId ?? null)) {
        devParts.push(dev.task.parentId ? 'Subtask' : 'Top-level task');
        cldParts.push(cld.task.parentId ? 'Subtask' : 'Top-level task');
      }
      if (devParts.length) {
        diffs.push({
          title: itemName(dev.task) || itemName(cld.task),
          context: `${dev.category.name} › ${dev.list.name}`,
          device: devParts.join('\n'),
          cloud: cldParts.join('\n'),
        });
      }
    }
  }

  return diffs;
}

function diffPreview(deviceWorkspace, cloudWorkspace) {
  const diffs = workspaceDifferences(deviceWorkspace, cloudWorkspace);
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
        <div class="sync-diff-side"><span>This device</span><span class="sync-change-value">${e(device)}</span></div>
        <div class="sync-diff-side"><span>Cloud</span><span class="sync-change-value">${e(cloud)}</span></div>
      </div>
    </div>`).join('')}
    ${more}
  </section>`;
}

function reviewChanges(issues) {
  return issues.map(({ title, field, device, cloud }, i) => {
    const group = `sync-change-${i}`;
    const combine = field === 'Details';
    return `<fieldset class="sync-change">
      <legend>${e(title)} · ${e(field)}</legend>
      <div class="sync-change-options">${[['device', 'This device', device], ['cloud', 'Cloud', cloud]].map(([side, label, value]) => `
        <label><span><input type="radio" name="${group}" value="${side}" required> ${label}</span>
          <span class="sync-change-value">${e(value || 'Empty')}</span>
        </label>`).join('')}</div>
      ${combine ? `<label class="sync-combine"><input type="radio" name="${group}" value="combine"> Write a combined version</label>
        <textarea name="${group}-text" aria-label="Combined details for ${e(title)}" maxlength="10000" disabled hidden></textarea>` : ''}
    </fieldset>`;
  }).join('');
}

function returnToPanel(dialog, control, restore) {
  const panel = dialog.firstElementChild;
  const body = panel.querySelector('.compact-dialog-body');
  const scrollTop = body.scrollTop;
  return () => {
    restore(panel);
    body.scrollTop = scrollTop;
    const focus = control.isConnected ? control
      : panel.querySelector('[data-remove-recovery]') || panel.querySelector('#dialog-title');
    focus.focus({ preventScroll: true });
    focus.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  };
}

// What a recovery copy is a copy of: one side of a choice between two workspaces, or a shared list.
const recoveryName = ({ side, name }) => side === 'list' ? `Shared list “${name || 'List'}”` : side === 'cloud' ? 'Cloud copy' : 'Device copy';
const recoveryReason = ({ reason }) => (reason && t.recoveryReasons[reason]) || '';

function confirmRecoveryRemoval({ sync, recovery, trigger, dialog, open, back }) {
  const copy = recoveryName(recovery);
  const savedAt = new Date(recovery.savedAt).toLocaleString();
  open(compactDialogHTML('Remove recovery copy?', `
    <p class="dialog-description">${e(copy)} · ${e(savedAt)}</p>
    <p class="dialog-description">This removes the recovery copy from this device.</p>
    <p class="danger-text" role="alert" hidden></p>`, `
    <button type="button" class="danger-button" id="confirm-remove-recovery">Remove</button>`, { headerBack: true }));
  const backButton = dialog.querySelector('[data-action="dialog.back"]');
  backButton.onclick = back;
  dialog.querySelector('#dialog-title').focus();

  dialog.querySelector('#confirm-remove-recovery').onclick = async () => {
    try {
      await sync.removeRecovery(recovery.id);
    } catch {
      const error = dialog.querySelector('[role="alert"]');
      error.hidden = false;
      error.textContent = 'Couldn’t remove the recovery copy. Try again.';
      return;
    }
    trigger.closest('.sync-copy').remove();
    back();
  };
}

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
  dialog.querySelector('[data-action="dialog.back"]').onclick = back;
  dialog.querySelector('#dialog-title').focus();

  dialog.querySelector('#confirm-restore-recovery').onclick = () => {
    const problem = restoreWorkspace(recovery);
    if (!problem) return;
    const error = dialog.querySelector('[role="alert"]');
    error.hidden = false;
    error.textContent = problem;
  };
}

export function showSyncDialog(options) {
  const { sync, workspace, dialog, open, close, download, resolved } = options;
  const { label, mode, error } = sync.status;
  const detail = mode === 'reload' ? `${sync.status.detail} ${isAndroid ? t.reopenToRetry : t.reloadToRetry}` : sync.status.detail;
  const conflict = sync.conflict;
  const review = conflict?.issues;
  let controls = '';
  let primary = '<button type="button" class="primary-button" id="sync-retry">Check sync</button>';

  if (conflict) {
    const description = review
      ? 'Noticas can combine the other edits. Review these changes before syncing. Both original versions will be saved as recovery copies on this device for 30 days.'
      : conflict.older
        ? `The cloud has an older copy of your workspace than this device has already synced. This can happen after the server is restored from a backup.
        Usually you should keep this device’s copy. Noticas will keep the other version as a recovery copy on this device for 30 days.`
      : `${conflict.limit ? '' : conflict.first
        ? 'This device and the cloud already have workspaces.'
        : conflict.complex ? 'Some changes depend on each other and need to be kept together.'
          : 'This device and the cloud changed before Noticas could establish a shared version.'}
        Choose which workspace to sync. Noticas will keep the other version as a recovery copy on this device for 30 days.`;
    controls = `<p class="dialog-description">${description}</p>
      ${review ? reviewChanges(review) : diffPreview(workspace, conflict.workspace)}
      <div class="sync-copy"><div><strong>This device</strong><small>${count(workspace)}</small></div>
        <button type="button" id="sync-export-device" class="text-button">Export device copy</button></div>
      <div class="sync-copy"><div><strong>Cloud</strong><small>${count(conflict.workspace)}</small></div>
        <button type="button" id="sync-export-cloud" class="text-button">Export cloud copy</button></div>`;
    primary = review ? '<button type="submit" class="primary-button">Apply changes</button>'
      : `<button type="button" id="sync-use-device" class="secondary-button">Use this device</button>
      <button type="button" id="sync-use-cloud" class="secondary-button">Use cloud workspace</button>`;
  }

  const content = `
    ${detail ? `<p class="dialog-description">${e(detail)}</p>` : ''}
    ${error ? `<p class="dialog-description"><small>${t.browserError}: ${e(error)}</small></p>` : ''}
    ${controls}
    <p class="danger-text" id="sync-error" role="alert" hidden></p>`;
  const actions = button('dialog.close', t.cancel, null, 'secondary-button') + primary;
  const title = review ? t.reviewChanges : conflict ? 'Choose a workspace' : label;
  open(compactDialogHTML(title, content, actions, { wide: true, form: Boolean(review) }));
  dialog.querySelector('#dialog-title').focus();

  function showError(message) {
    const alert = dialog.querySelector('#sync-error');
    alert.hidden = false;
    alert.textContent = message;
  }
  const form = dialog.querySelector('form');
  if (form) dialog.addEventListener('close', () => form.remove(), { once: true });
  const retry = dialog.querySelector('#sync-retry');
  if (retry) retry.onclick = () => { close(); sync.wake(); };

  if (conflict) {
    dialog.querySelector('#sync-export-device').onclick = () => downloadCopy(download, serializeBackup(workspace), 'device', showError);
    dialog.querySelector('#sync-export-cloud').onclick = () => downloadCopy(download, serializeBackup(conflict.workspace), 'cloud', showError);
    if (review) {
      form.onchange = ({ target }) => {
        if (target.type !== 'radio') return;
        const textarea = form.elements.namedItem(`${target.name}-text`);
        if (!textarea) return;
        textarea.hidden = textarea.disabled = target.value !== 'combine';
        if (!textarea.disabled) textarea.focus();
      };
      form.onsubmit = event => {
        event.preventDefault();
        const fields = new FormData(form);
        const choices = new Map(review.map(({ id }, i) => {
          const group = `sync-change-${i}`;
          const choice = fields.get(group);
          return [id, choice === 'combine' ? { text: fields.get(`${group}-text`).trim() } : choice];
        }));
        try {
          const result = sync.resolveMerge(choices, conflict);
          if (result === 'review') showSyncDialog(options);
          else if (result) { resolved?.(); close(); }
          else showError(resolveError(sync));
        } catch (error) { showError(error.message); }
      };
    } else for (const choice of ['device', 'cloud']) {
      dialog.querySelector(`#sync-use-${choice}`).onclick = () => {
        try {
          if (sync.resolve(choice, conflict)) { resolved?.(); close(); }
          else showError(resolveError(sync));
        } catch (error) { showError(error.message); }
      };
    }
  }
}

// `download` saves a copy with its pictures and resolves to how many of them it couldn't get, which is said.
async function downloadCopy(download, backup, suffix, say) {
  try {
    const missing = await download(backup, suffix);
    if (missing) say(p.backupImagesMissing(missing, { offline: globalThis.navigator?.onLine === false }));
  } catch { say(t.backupExportFailed); }
}

// Another tab's save is taken up once this dialog closes, so only its own changes need reviewing again.
function resolveError(sync) {
  return sync.error && sync.error !== STORAGE_CONFLICT ? sync.error : 'The workspace changed. Close this dialog and review the changes again.';
}

// A copy of a shared list goes back onto the board as a list of the person's own; the other copies are whole
// workspaces, which can be restored directly (replacing everything) or downloaded as a backup file.
export function showRecoveryCopies({ sync, dialog, open, confirm, restore, download, addList, restoreWorkspace, email }) {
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
  dialog.querySelector('#dialog-title').focus();
  for (const button of dialog.querySelectorAll('[data-recovery]')) {
    button.onclick = () => downloadCopy(download, recoveries[button.dataset.recovery].backup, 'recovery', message => {
      const error = dialog.querySelector('.sync-recoveries [role="alert"]');
      if (!error) return;
      error.textContent = message;
      error.hidden = false;
    });
  }
  for (const trigger of dialog.querySelectorAll('[data-restore-recovery]')) {
    const recovery = recoveries[trigger.dataset.restoreRecovery];
    trigger.onclick = () => confirmRecoveryRestore({ recovery, email, dialog, open: confirm, back: returnToPanel(dialog, trigger, restore), restoreWorkspace });
  }
  for (const button of dialog.querySelectorAll('[data-add-recovery]')) {
    button.onclick = async () => {
      const error = dialog.querySelector('.sync-recoveries [role="alert"]');
      error.hidden = true;
      button.disabled = true;
      // The list is on the board before its copy is let go of, so a failure between the two leaves both.
      const problem = await addList(recoveries[button.dataset.addRecovery]);
      if (!problem) return;
      button.disabled = false;
      error.textContent = problem;
      error.hidden = false;
    };
  }
  for (const trigger of dialog.querySelectorAll('[data-remove-recovery]')) {
    const recovery = recoveries[trigger.dataset.removeRecovery];
    trigger.onclick = () => confirmRecoveryRemoval({ sync, recovery, trigger, dialog, open: confirm, back: returnToPanel(dialog, trigger, restore) });
  }
}
