import { account, accountLabel } from './account.js';
import { IMAGE_NEARLY_FULL_BYTES, IMAGE_QUOTA_BYTES, WORKSPACE_NEARLY_FULL } from './core.js';
import { isAndroid } from './platform.js';
import { androidUpdate } from './android-update.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { currentAppearance } from './theme.js';
import { appearanceHTML as baseAppearanceHTML, appearanceSummary, attachThemePicker, updateThemePicker } from './appearance.js';
import { weekdayName } from './reminder-format.js';
import { soundsEnabled } from './sounds.js';
import { showIdsEnabled } from './item-ids.js';
import { categoryTabsChoices, categoryTabsPosition } from './category-tabs.js';
import { selectWeekStart, weekStartChoice, weekStartChoices } from './week-start.js';
import { selectTimeFormat, timeFormatChoice, timeFormatChoices } from './time-format.js';
import { button, compactDialogHTML } from './view.js';
import { icon } from './icons.js';

export { attachThemePicker };

export function appearanceHTML() {
  return baseAppearanceHTML({ headerBack: true });
}

export function localWorkspaceMenuHTML() {
  const content = `<div class="settings-page">
    <p class="dialog-description">${t.localWorkspaceDetail}</p>
    <section class="settings-actions">
      ${button('local.createAccount', t.createAccount, null)}
      ${button('local.signIn', t.signIn, null)}
    </section>
    <section class="settings-actions">
      ${button('local.deleteData', t.localDeleteData, null, 'danger-text', 'aria-haspopup="dialog"')}
    </section>
  </div>`;
  return compactDialogHTML(t.localWorkspace, content, null, { headerBack: true });
}

/** @param {{ recoveryCodeSetUp?: boolean | null, syncStatus?: { action: string, label: string, danger?: boolean } | null }} [options] */
export function accountMenuHTML({ recoveryCodeSetUp = null, syncStatus = null } = {}) {
  const recoveryStatus = recoveryCodeSetUp === false ? t.recoveryCodeNotSetUp : '';
  const emailValue = account.emailChangeUnfinished ? t.finishEmailChange : (account.email || '');
  const nameRow = account.setName ? `<button type="button" data-action="account.name" aria-haspopup="dialog">
        <span>${t.accountNameLabel}</span><span class="settings-value">${e(account.name || t.accountNameNotSet)}</span>
      </button>` : account.name ? `<div class="settings-choice">
        <span>${t.accountNameLabel}</span><span class="settings-value">${e(account.name)}</span>
      </div>` : '';
  const emailRow = account.requestEmailChange ? `<button type="button" data-action="account.changeEmail" aria-haspopup="dialog">
        <span>${t.accountEmail}</span><span class="settings-value${account.emailChangeUnfinished ? ' danger-text' : ''}">${e(emailValue)}</span>
      </button>` : account.email ? `<div class="settings-choice">
        <span>${t.accountEmail}</span><span class="settings-value">${e(account.email)}</span>
      </div>` : '';
  const syncRow = syncStatus ? `<button type="button" data-action="${e(syncStatus.action)}"${syncStatus.action === 'sync' ? ' aria-haspopup="dialog"' : ''}>
        <span>Sync</span><span class="settings-value account-sync-status${syncStatus.danger ? ' danger-text' : ''}">${e(syncStatus.label)}</span>
      </button>` : '';
  const content = `<div class="settings-page">
    <section class="settings-actions">
      ${nameRow}
      ${emailRow}
      ${account.changePassword ? button('account.changePassword', t.changePassword, null, '', 'aria-haspopup="dialog"') : ''}
      <button type="button" data-action="account.recoveryCode" aria-haspopup="dialog">
        <span>${t.recoveryCode}</span><span class="settings-value recovery-code-status">${e(recoveryStatus)}</span>
      </button>
      ${account.id ? button('account.blocked', t.blockedPeopleTitle, null, '', 'aria-haspopup="dialog"') : ''}
      ${syncRow}
    </section>
    ${account.signOut || account.deleteAccount ? `<section class="settings-actions">
      ${account.signOut ? button('account.signOut', t.signOut, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.deleteAccount ? button('account.delete', t.deleteAccount, null, 'danger-text', 'aria-haspopup="dialog"') : ''}
    </section>` : ''}
  </div>`;
  return compactDialogHTML(t.accountTitle, content, null, { headerBack: true });
}

/** @param {{ id: string, email: string, name?: string | null }[] | null} people @param {string} [error] */
export function blockedPeopleHTML(people, error = '') {
  const rows = error ? ''
    : people === null ? `<li class="share-person"><small>${t.blockedPeopleLoading}</small></li>`
    : people.length ? people.map(person => `<li class="share-person"><span>${person.name ? `${e(person.name)}<span class="share-address">${e(person.email)}</span>` : e(person.email)}</span>
        <button type="button" class="text-button" data-unblock-person="${e(person.id)}">${t.unblock}</button></li>`).join('')
    : `<li class="share-person"><small>${t.blockedPeopleEmpty}</small></li>`;
  const body = `<p class="dialog-description">${t.blockedPeopleIntro}</p>
    ${rows ? `<ul class="share-people" aria-label="${t.blockedPeopleTitle}">${rows}</ul>` : ''}
    <p role="alert" class="danger-text share-error"${error ? '' : ' hidden'}>${e(error)}</p>`;
  return compactDialogHTML(t.blockedPeopleTitle, body, null, { headerBack: true });
}

/** Image storage as the Storage page shows it: the usage, or a note that it shows once known. @param {number | null} used */
export function imageUsageText(used) {
  return used === null ? t.imageUsageUnknown : p.imageUsage(used, IMAGE_QUOTA_BYTES);
}

/**
 * The Storage row's figure: the fuller of the workspace's space and image storage, from 0 to 1, and whether either is
 * nearly full. `imageUsage` is in bytes, null when not yet known, or undefined when images stay on this device.
 * @param {number} spaceUsed
 * @param {number | null} [imageUsage]
 */
export function storageSummary(spaceUsed, imageUsage) {
  const images = typeof imageUsage === 'number' ? imageUsage / IMAGE_QUOTA_BYTES : 0;
  return {
    share: Math.max(spaceUsed, images),
    nearlyFull: spaceUsed >= WORKSPACE_NEARLY_FULL || (typeof imageUsage === 'number' && imageUsage >= IMAGE_NEARLY_FULL_BYTES),
  };
}
/** @param {boolean} full */
const nearlyFull = full => full ? ' data-nearly-full' : '';
/** @param {number} share */
const meterShare = share => Math.min(1, Math.max(0, share)).toFixed(4);

/**
 * @typedef {keyof typeof t.weekStarts} WeekStartChoice
 * @typedef {keyof typeof t.timeFormats} TimeFormatChoice
 * @typedef {keyof typeof t.categoryTabsPositions} CategoryTabsChoice
 * @typedef {{ space: ReturnType<typeof import('./core.js').workspaceSpace>, imageUsage?: number | null }} StorageShown
 */

/**
 * What takes the space, as a bar and a row for each part, then the image storage when images go to the account.
 * `space` is as workspaceSpace gives it; `imageUsage` as storageSummary takes it. `completed`: how many completed tasks
 * the person's own lists hold, and `purgeable`: how much in Recently deleted they can delete for good. The page offers
 * to delete each.
 * @param {StorageShown & { completed?: number, purgeable?: number }} options
 */
function storageSectionsHTML({ space, imageUsage = undefined, completed = 0, purgeable = 0 }) {
  const parts = /** @type {const} */ (['open', 'completed', 'deleted']);
  const imageShare = typeof imageUsage === 'number' ? imageUsage / IMAGE_QUOTA_BYTES : 0;
  return `<section class="storage-section">
      <div class="settings-choice">
        <span>${t.storageTasks}</span>
        <span class="settings-value"${nearlyFull(space.used >= WORKSPACE_NEARLY_FULL)}>${e(p.spaceUsage(space.used))}</span>
      </div>
      <div class="storage-meter" aria-hidden="true">${parts.map(part => `<span data-part="${part}" style="--share:${meterShare(space[part])}"></span>`).join('')}</div>
      <ul class="storage-parts">${parts.map(part => `<li>
        <span class="storage-key" data-part="${part}" aria-hidden="true"></span>
        <span>${t.storageParts[part]}</span>
        <span class="settings-value">${e(space[part] > 0 ? p.spaceUsage(space[part]) : '0%')}</span>
      </li>`).join('')}</ul>
      ${completed || purgeable ? `<div class="storage-actions">
        ${completed ? button('storage.deleteCompleted', t.deleteCompleted, null, 'secondary-button danger-text', 'aria-haspopup="dialog"') : ''}
        ${purgeable ? button('storage.emptyTrash', t.emptyRecentlyDeleted, null, 'secondary-button danger-text', 'aria-haspopup="dialog"') : ''}
      </div>` : ''}
      <p class="dialog-description">${t.storageTasksDetail}</p>
    </section>
    ${imageUsage === undefined ? '' : `<section class="storage-section image-usage">
      <div class="settings-choice">
        <span>${t.imageStorage}</span>
        <span class="settings-value"${nearlyFull(imageUsage !== null && imageUsage >= IMAGE_NEARLY_FULL_BYTES)}>${e(imageUsageText(imageUsage))}</span>
      </div>
      <div class="storage-meter" aria-hidden="true"><span data-part="images" style="--share:${meterShare(imageShare)}"></span></div>
      <p class="dialog-description">${t.storageImagesDetail}</p>
    </section>`}`;
}

export function dateTimeHTML() {
  const content = `<div class="settings-page">
    <section class="settings-actions">
      <div class="settings-choice">
        <span id="week-start-label">${t.weekStart}</span>
        <div id="week-start-picker" class="theme-picker" role="radiogroup" aria-labelledby="week-start-label">
          ${/** @type {WeekStartChoice[]} */ (weekStartChoices).map(choice => {
            const label = weekdayName(choice === 'monday' ? 1 : 0);
            return `<label class="theme-option week-start-option" data-tooltip="${e(label)}">
            <input type="radio" name="week-start" value="${choice}" class="sr-only" aria-label="${e(label)}"${choice === weekStartChoice() ? ' checked' : ''}>
            <span aria-hidden="true">${t.weekStarts[choice]}</span>
          </label>`;
          }).join('')}
        </div>
      </div>
      <p class="week-start-status theme-status danger-text" role="status"></p>
      <div class="settings-choice">
        <span id="time-format-label">${t.timeFormat}</span>
        <div id="time-format-picker" class="theme-picker" role="radiogroup" aria-labelledby="time-format-label">
          ${/** @type {TimeFormatChoice[]} */ (timeFormatChoices).map(choice => `<label class="theme-option week-start-option" data-tooltip="${e(t.timeFormatExamples[choice])}">
            <input type="radio" name="time-format" value="${choice}" class="sr-only" aria-label="${e(t.timeFormatNames[choice])}"${choice === timeFormatChoice() ? ' checked' : ''}>
            <span aria-hidden="true">${t.timeFormats[choice]}</span>
          </label>`).join('')}
        </div>
      </div>
      <p class="time-format-status theme-status danger-text" role="status"></p>
    </section>
  </div>`;
  return compactDialogHTML(t.dateTime, content, null, { headerBack: true });
}

/**
 * `spaceUsed`: how much of its size limit the workspace takes, from 0 to 1. `imageUsage`: as storageSummary takes it.
 * @param {{ haptics: boolean, trashCount?: number, archivedCount?: number, imageUsage?: number | null, spaceUsed?: number }} options
 */
export function settingsHTML({ haptics, trashCount = 0, archivedCount = 0, imageUsage = undefined, spaceUsed = 0 }) {
  const summary = storageSummary(spaceUsed, imageUsage);
  const weekStart = /** @type {WeekStartChoice} */ (weekStartChoice());
  const timeFormat = /** @type {TimeFormatChoice} */ (timeFormatChoice());
  const dateTimeSummary = `${t.weekStarts[weekStart]} · ${t.timeFormats[timeFormat]}`;
  const profile = account.id ? `<section class="settings-actions">
      <button type="button" data-action="account.menu" aria-haspopup="dialog">
        <span>${t.accountTitle}</span><span class="settings-value">${e(accountLabel() || '')}</span>
      </button>
    </section>` : account.localMode ? `<section class="settings-actions">
      <button type="button" data-action="local.menu" aria-haspopup="dialog">
        <span>${t.localWorkspace}</span><span class="settings-value">${t.localWorkspaceValue}</span>
      </button>
    </section>` : '';
  const content = `<div class="settings-page">
    ${profile}
    <section class="settings-actions">
      <button type="button" data-action="settings.appearance" aria-haspopup="dialog">
        <span>${t.appearance}</span><span class="settings-value">${appearanceSummary(currentAppearance())}</span>
      </button>
      <button type="button" data-action="settings.dateTime" aria-haspopup="dialog">
        <span>${t.dateTime}</span><span class="settings-value">${e(dateTimeSummary)}</span>
      </button>
      <label class="settings-toggle">
        <span id="sounds-label">${t.sounds}</span>
        <input type="checkbox" role="switch" id="sounds-toggle" class="sr-only" aria-labelledby="sounds-label" ${soundsEnabled() ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>
      <p class="sounds-status theme-status danger-text" role="status"></p>
      ${!isAndroid ? `<div class="settings-choice desktop-only-setting">
        <span id="category-tabs-label">${t.categoryTabs}</span>
        <div id="category-tabs-picker" class="theme-picker" role="radiogroup" aria-labelledby="category-tabs-label">
          ${/** @type {CategoryTabsChoice[]} */ (categoryTabsChoices).map(choice => `<label class="theme-option week-start-option">
            <input type="radio" name="category-tabs" value="${choice}" class="sr-only"${choice === categoryTabsPosition() ? ' checked' : ''}>
            <span>${t.categoryTabsPositions[choice]}</span>
          </label>`).join('')}
        </div>
      </div>
      <p class="category-tabs-status theme-status danger-text desktop-only-setting" role="status"></p>` : ''}
      ${!isAndroid ? `<label class="settings-toggle">
        <span id="show-ids-label" class="settings-toggle-copy">
          <span>${t.showIds}</span>
          <small id="show-ids-description" class="settings-toggle-hint">${t.showIdsHint}</small>
        </span>
        <input type="checkbox" role="switch" id="show-ids-toggle" class="sr-only" aria-labelledby="show-ids-label" aria-describedby="show-ids-description" ${showIdsEnabled() ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>
      <p class="show-ids-status theme-status danger-text" role="status"></p>` : ''}
      ${isAndroid ? `<label class="settings-toggle">
        <span id="haptics-label">${t.haptics}</span>
        <input type="checkbox" role="switch" id="haptics-toggle" class="sr-only" aria-labelledby="haptics-label" ${haptics ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>` : ''}
    </section>
    <section class="settings-actions">
      ${button('category.manage', t.manageCategories, null, '', 'aria-haspopup="dialog"')}
      ${archivedCount ? `<button type="button" data-action="category.archived" aria-haspopup="dialog">
        <span>${t.archivedCategories}</span><span class="settings-value">${archivedCount}</span>
      </button>` : ''}
      <button type="button" data-action="settings.trash" aria-haspopup="dialog">
        <span>${t.recentlyDeleted}</span><span class="settings-value">${p.trashCount(trashCount)}</span>
      </button>
      <button type="button" data-action="settings.backups" aria-haspopup="dialog">
        <span>${t.dataAndBackups}</span><span class="settings-value storage-summary"${nearlyFull(summary.nearlyFull)}>${summary.nearlyFull ? e(p.spaceUsage(summary.share)) : ''}</span>
      </button>
    </section>
    <footer class="settings-actions">
      ${isAndroid && androidUpdate() ? `<button type="button" data-action="settings.about" aria-haspopup="dialog" aria-label="${t.about}, ${t.newVersionAvailable}">
        <span>${t.about}<span class="update-dot" aria-hidden="true"></span></span>
      </button>` : button('settings.about', t.about, null, '', 'aria-haspopup="dialog"')}
    </footer>
  </div>`;
  return compactDialogHTML(t.settings, content, null, { headerClose: true, headerBladeClose: true });
}

// A settings row led by an icon: what goes out of Noticas shows a download, what comes in an upload.
/** @param {string} action @param {string} name @param {string} label @param {string} attrs */
const iconRow = (action, name, label, attrs) =>
  `<button type="button" data-action="${action}" class="settings-icon-row" ${attrs}>${icon(name)}<span>${label}</span></button>`;

/**
 * Data & backups: short rows in three groups. Storage first (a Space used row that opens its own page,
 * storagePageHTML, and shows how full the fuller of the workspace and image storage is), then backups, then files for
 * other apps.
 * `space` is as workspaceSpace gives it; `imageUsage` as storageSummary takes it.
 * @param {StorageShown & { hasRecoveryCopies: boolean, lastExport: string }} options
 */
export function backupsHTML({ hasRecoveryCopies, lastExport, space, imageUsage = undefined }) {
  const summary = space ? storageSummary(space.used, imageUsage) : null;
  const content = `<div class="settings-page backups-page">
    ${summary ? `<section class="settings-actions">
      <h3>${t.storage}</h3>
      <button type="button" data-action="backup.storage" aria-haspopup="dialog">
        <span>${t.spaceUsed}</span><span class="settings-value storage-share"${nearlyFull(summary.nearlyFull)}>${e(p.spaceUsage(summary.share))}</span>
      </button>
    </section>` : ''}
    <section class="settings-actions">
      <h3>${t.backup}</h3>
      <button type="button" data-action="backup.export" class="settings-icon-row">
        ${icon('download')}<span>${t.exportBackup}</span><span id="backup-last-export" class="settings-value">${e(lastExport)}</span>
      </button>
      ${iconRow('backup.restore', 'upload', t.restoreFromBackup, 'aria-haspopup="dialog"')}
      ${hasRecoveryCopies ? iconRow('backup.recovery', 'clock', t.recoveryCopies, 'aria-haspopup="dialog"') : ''}
      <small id="backup-export-error" class="backups-note danger-text" role="alert" hidden></small>
    </section>
    <section class="settings-actions">
      <h3>${t.otherApps}</h3>
      ${iconRow('backup.markdown', 'download', t.exportMarkdown, 'aria-describedby="markdown-hint"')}
      ${iconRow('backup.googleTasks', 'upload', t.googleTasks, 'aria-haspopup="dialog"')}
      ${iconRow('backup.googleKeep', 'upload', t.googleKeep, 'aria-haspopup="dialog"')}
      <small id="markdown-status" class="backups-note" role="status"></small>
      <small id="markdown-error" class="backups-note danger-text" role="alert" hidden></small>
      <small id="markdown-hint" class="backups-note">${t.markdownHint}</small>
    </section>
  </div>`;
  return compactDialogHTML(t.dataAndBackups, content, null, { headerBack: true });
}

/** Storage, a page of its own under Data & backups: what takes the space, and the deletions that free it. */
/** @param {StorageShown & { completed?: number, purgeable?: number }} options */
export function storagePageHTML({ space, imageUsage = undefined, completed = 0, purgeable = 0 }) {
  const content = `<div class="settings-page storage-page">
    ${storageSectionsHTML({ space, imageUsage, completed, purgeable })}
  </div>`;
  return compactDialogHTML(t.storage, content, null, { headerBack: true });
}

/** The desktop sidebar `trigger` sits in, when the account panel opens over it from the left edge. @param {Element | null | undefined} trigger */
export function sidebarOf(trigger) {
  return trigger && getComputedStyle(trigger).getPropertyValue('--tooltip-side').trim() === 'end'
    ? trigger.closest('.sidebar') : null;
}

/** @param {HTMLElement} dialog @param {Element | null | undefined} trigger */
export function positionAccountPanel(dialog, trigger) {
  if (trigger) {
    // In the desktop sidebar the account sits at the bottom left, so the blade opens from the left edge covering it.
    dialog.classList.toggle('beside', Boolean(sidebarOf(trigger)));
  }
  const viewport = window.visualViewport;
  if (viewport?.scale === 1) {
    dialog.style.setProperty('--account-viewport-top', `${viewport.offsetTop}px`);
    dialog.style.setProperty('--account-viewport-height', `${viewport.height}px`);
  } else {
    dialog.style.removeProperty('--account-viewport-top');
    dialog.style.removeProperty('--account-viewport-height');
  }
}

/** @param {HTMLDialogElement} dialog */
export function attachWeekStartPicker(dialog) {
  const picker = /** @type {HTMLElement | null} */ (dialog.querySelector('#week-start-picker'));
  if (!picker) return;
  const status = dialog.querySelector('.week-start-status');
  picker.onchange = ({ target }) => {
    if (status && target instanceof HTMLInputElement) status.textContent = selectWeekStart(target.value) ? '' : t.weekStartSaveFailed;
  };
}

/** @param {HTMLDialogElement} dialog @param {() => void} onChange Shows reminder times again in the chosen format. */
export function attachTimeFormatPicker(dialog, onChange) {
  const picker = /** @type {HTMLElement | null} */ (dialog.querySelector('#time-format-picker'));
  if (!picker) return;
  const status = dialog.querySelector('.time-format-status');
  picker.onchange = ({ target }) => {
    if (status && target instanceof HTMLInputElement) status.textContent = selectTimeFormat(target.value) ? '' : t.timeFormatSaveFailed;
    onChange();
  };
}

/** @param {HTMLDialogElement} dialog */
export function updateSettingsTheme(dialog) {
  if (!dialog.open) return;
  const appearance = updateThemePicker(dialog);
  const summary = dialog.querySelector('[data-action="settings.appearance"] .settings-value');
  if (summary) summary.innerHTML = appearanceSummary(appearance);
}
