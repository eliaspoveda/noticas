import { account, accountLabel } from './account.js';
import { IMAGE_NEARLY_FULL_BYTES, IMAGE_QUOTA_BYTES, WORKSPACE_NEARLY_FULL } from './core.js';
import { isAndroid } from './platform.js';
import { androidUpdate } from './android-update.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { colorThemes, currentAppearance, selectColorTheme, selectMode } from './theme.js';
import { icon } from './icons.js';
import { weekdayName } from './reminder-format.js';
import { soundsEnabled } from './sounds.js';
import { listWidthChoice, listWidthChoices, selectListWidth } from './list-width.js';
import { selectWeekStart, weekStartChoice, weekStartChoices } from './week-start.js';
import { selectTimeFormat, timeFormatChoice, timeFormatChoices } from './time-format.js';
import { accountAvatarHTML, button, compactDialogHTML } from './view.js';

const themeIcons = { auto: 'monitor', light: 'sun', dark: 'moon' };

export function accountMenuHTML({ recoveryCodeSetUp = null } = {}) {
  const recoveryStatus = recoveryCodeSetUp === null ? '' : recoveryCodeSetUp ? t.recoveryCodeSetUp : t.recoveryCodeNotSetUp;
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
  const content = `<div class="settings-page">
    <section class="settings-actions">
      ${nameRow}
      ${emailRow}
      ${account.changePassword ? button('account.changePassword', t.changePassword, null, '', 'aria-haspopup="dialog"') : ''}
      <button type="button" data-action="account.recoveryCode" aria-haspopup="dialog">
        <span>${t.recoveryCode}</span><span class="settings-value recovery-code-status">${e(recoveryStatus)}</span>
      </button>
    </section>
    ${account.signOut || account.deleteAccount ? `<section class="settings-actions">
      ${account.signOut ? button('account.signOut', t.signOut, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.deleteAccount ? button('account.delete', t.deleteAccount, null, 'danger-text', 'aria-haspopup="dialog"') : ''}
    </section>` : ''}
  </div>`;
  return compactDialogHTML(t.accountTitle, content, null, { headerBack: true });
}

/** Image storage as the Storage page shows it: the usage, or a note that it shows once known. */
export function imageUsageText(used) {
  return used === null ? t.imageUsageUnknown : p.imageUsage(used, IMAGE_QUOTA_BYTES);
}

/**
 * The Storage row's figure: the fuller of the workspace's space and image storage, from 0 to 1, and whether either is
 * nearly full. `imageUsage` is in bytes, null when not yet known, or undefined when images stay on this device.
 */
export function storageSummary(spaceUsed, imageUsage) {
  const images = typeof imageUsage === 'number' ? imageUsage / IMAGE_QUOTA_BYTES : 0;
  return {
    share: Math.max(spaceUsed, images),
    nearlyFull: spaceUsed >= WORKSPACE_NEARLY_FULL || (typeof imageUsage === 'number' && imageUsage >= IMAGE_NEARLY_FULL_BYTES),
  };
}
const nearlyFull = full => full ? ' data-nearly-full' : '';
const meterShare = share => Math.min(1, Math.max(0, share)).toFixed(4);

/**
 * What takes the space, as a bar and a row for each part, then the image storage when images go to the account.
 * `space` is as workspaceSpace gives it; `imageUsage` as storageSummary takes it. `completed`: how many completed tasks
 * the person's own lists hold, and `purgeable`: how much in Recently deleted they can delete for good. The page offers
 * to delete each.
 */
export function storageSectionsHTML({ space, imageUsage = undefined, completed = 0, purgeable = 0 }) {
  const parts = /** @type {const} */ (['open', 'completed', 'deleted']);
  const imageShare = typeof imageUsage === 'number' ? imageUsage / IMAGE_QUOTA_BYTES : 0;
  return `<section class="storage-section">
      <h3>${t.storage}</h3>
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
          ${weekStartChoices.map(choice => {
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
          ${timeFormatChoices.map(choice => `<label class="theme-option week-start-option" data-tooltip="${e(t.timeFormatExamples[choice])}">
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

// `spaceUsed`: how much of its size limit the workspace takes, from 0 to 1. `imageUsage`: as storageSummary takes it.
export function settingsHTML({ haptics, trashCount = 0, imageUsage = undefined, spaceUsed = 0 }) {
  const summary = storageSummary(spaceUsed, imageUsage);
  const dateTimeSummary = `${t.weekStarts[weekStartChoice()]} · ${t.timeFormats[timeFormatChoice()]}`;
  const profile = account.id ? `<section class="settings-actions">
      <button type="button" class="settings-profile" data-action="account.menu" aria-haspopup="dialog"
        aria-label="${e(accountLabel() ? `${t.account}, ${accountLabel()}` : t.account)}">
        ${accountAvatarHTML()}
        <strong>${e(accountLabel() || t.account)}</strong>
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
      ${isAndroid ? `<label class="settings-toggle">
        <span id="haptics-label">${t.haptics}</span>
        <input type="checkbox" role="switch" id="haptics-toggle" class="sr-only" aria-labelledby="haptics-label" ${haptics ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>` : ''}
    </section>
    <section class="settings-actions">
      ${button('category.manage', t.manageCategories, null, '', 'aria-haspopup="dialog"')}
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
  return compactDialogHTML(t.settings, content, null, { headerClose: true });
}

export function backupsHTML({ hasRecoveryCopies, lastExport, space, imageUsage = undefined, completed = 0, purgeable = 0 }) {
  const content = `<div class="settings-page backups-page">
    <section class="backups-export">
      <p class="dialog-description">${t.backupsDetail}</p>
      <div class="backups-export-actions">
        <button type="button" data-action="backup.export" class="primary-button" aria-describedby="backup-last-export">${t.exportBackup}</button>
        <button type="button" data-action="backup.markdown" class="secondary-button" aria-describedby="markdown-hint">${t.exportMarkdown}</button>
      </div>
      <small id="backup-last-export" class="backup-last-export">${e(lastExport)}</small>
      <small id="backup-export-error" class="danger-text" role="alert" hidden></small>
      <small id="markdown-hint" class="backup-last-export">${t.markdownHint}</small>
      <small id="markdown-status" class="backup-last-export" role="status"></small>
      <small id="markdown-error" class="danger-text" role="alert" hidden></small>
    </section>
    <section class="settings-actions">
      ${button('backup.restore', t.restoreFromBackup, null, '', 'aria-haspopup="dialog"')}
      ${button('backup.googleTasks', t.googleTasks, null, '', 'aria-haspopup="dialog"')}
      ${hasRecoveryCopies ? button('backup.recovery', t.recoveryCopies, null, '', 'aria-haspopup="dialog"') : ''}
    </section>
    ${space ? storageSectionsHTML({ space, imageUsage, completed, purgeable }) : ''}
  </div>`;
  return compactDialogHTML(t.dataAndBackups, content, null, { headerBack: true });
}

// Light and dark when the mode follows the device, otherwise only the one in use.
const modesInUse = mode => mode === 'auto' ? ['light', 'dark'] : [mode];

// The theme in use by name, or Auto when the mode follows the device, then the themes it uses as swatches in their own
// colours. With Auto, the two themes' names stay for screen readers.
function appearanceSummary(appearance) {
  const auto = appearance.mode === 'auto';
  const name = auto ? t.modes.auto : t.colorThemes[appearance[appearance.mode]];
  return `<span>${name}</span>` + modesInUse(appearance.mode).map(mode => `<span class="theme-swatch">`
    + `<span data-palette="${appearance[mode]}" aria-hidden="true"></span>`
    + (auto ? `<span class="sr-only">${t.modes[mode]}: ${t.colorThemes[appearance[mode]]}</span>` : '') + `</span>`).join('');
}

// The mode first, then each theme as a small board in its own colours: a list with Add task and two tasks.
export function appearanceHTML() {
  const appearance = currentAppearance();
  const inUse = modesInUse(appearance.mode);
  const content = `<div class="settings-page appearance-page">
    <section>
      <h3 id="theme-label">${t.mode}</h3>
      <div id="theme-picker" class="mode-picker" role="radiogroup" aria-labelledby="theme-label">
        ${Object.keys(themeIcons).map(mode => `<label class="theme-option mode-option">
          <input type="radio" name="theme" value="${mode}" class="sr-only"${mode === appearance.mode ? ' checked' : ''}>
          ${icon(themeIcons[mode])}<span>${t.modes[mode]}</span>
        </label>`).join('')}
      </div>
    </section>
    ${['light', 'dark'].map(mode => `<section class="theme-cards-section"${inUse.includes(mode) ? ' data-in-use' : ' hidden'}>
      <h3 id="${mode}-themes-label" class="theme-cards-heading">${icon(themeIcons[mode])}${t.themeSets[mode]}</h3>
      <div class="theme-cards" data-mode="${mode}" role="radiogroup" aria-labelledby="${mode}-themes-label">
        ${colorThemes[mode].map(theme => `<label class="theme-card">
          <input type="radio" name="${mode}-theme" value="${theme}" class="sr-only"${theme === appearance[mode] ? ' checked' : ''}>
          <span class="theme-preview" data-palette="${theme}" aria-hidden="true">
            <span class="theme-preview-list"><i class="theme-preview-add"></i><i></i><i></i></span>
          </span>
          <span>${t.colorThemes[theme]}</span>
        </label>`).join('')}
      </div>
    </section>`).join('')}
    <section class="settings-actions list-width-setting">
      <div class="settings-choice">
        <span id="list-width-label">${t.listWidth}</span>
        <div id="list-width-picker" class="theme-picker" role="radiogroup" aria-labelledby="list-width-label">
          ${listWidthChoices.map(choice => `<label class="theme-option week-start-option">
            <input type="radio" name="list-width" value="${choice}" class="sr-only"${choice === listWidthChoice() ? ' checked' : ''}>
            <span>${t.listWidths[choice]}</span>
          </label>`).join('')}
        </div>
      </div>
      <p class="list-width-status theme-status danger-text" role="status"></p>
    </section>
    <p class="theme-status danger-text" role="status"></p>
  </div>`;
  return compactDialogHTML(t.appearance, content, null, { headerBack: true });
}

/** The desktop sidebar `trigger` sits in, when the account panel opens beside it. */
export function sidebarOf(trigger) {
  return trigger && getComputedStyle(trigger).getPropertyValue('--tooltip-side').trim() === 'end'
    ? trigger.closest('.topbar') : null;
}

export function positionAccountPanel(dialog, trigger) {
  if (trigger) {
    // In the desktop sidebar the account sits at the bottom left, so the blade opens from the sidebar's edge.
    const sidebar = sidebarOf(trigger);
    dialog.classList.toggle('beside', Boolean(sidebar));
    if (sidebar) dialog.style.setProperty('--account-panel-left', `${sidebar.getBoundingClientRect().right}px`);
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

export function attachThemePicker(dialog) {
  const status = dialog.querySelector('.theme-status');
  const report = saved => { status.textContent = saved ? '' : t.themeSaveFailed; };
  const modes = dialog.querySelector('#theme-picker');
  if (modes) modes.onchange = ({ target }) => selectMode(target.value, target.closest('.theme-option'), report);
  for (const cards of dialog.querySelectorAll('.theme-cards')) {
    cards.onchange = ({ target }) => selectColorTheme(cards.dataset.mode, target.value, target.closest('.theme-card'), report);
  }
}

export function attachWeekStartPicker(dialog) {
  const picker = dialog.querySelector('#week-start-picker');
  if (!picker) return;
  const status = dialog.querySelector('.week-start-status');
  picker.onchange = ({ target }) => { status.textContent = selectWeekStart(target.value) ? '' : t.weekStartSaveFailed; };
}

/** @param {() => void} onChange Shows reminder times again in the chosen format. */
export function attachTimeFormatPicker(dialog, onChange) {
  const picker = dialog.querySelector('#time-format-picker');
  if (!picker) return;
  const status = dialog.querySelector('.time-format-status');
  picker.onchange = ({ target }) => {
    status.textContent = selectTimeFormat(target.value) ? '' : t.timeFormatSaveFailed;
    onChange();
  };
}

export function attachListWidthPicker(dialog) {
  const picker = dialog.querySelector('#list-width-picker');
  if (!picker) return;
  const status = dialog.querySelector('.list-width-status');
  picker.onchange = ({ target }) => { status.textContent = selectListWidth(target.value) ? '' : t.listWidthSaveFailed; };
}

export function updateSettingsTheme(dialog) {
  if (!dialog.open) return;
  const appearance = currentAppearance();
  for (const [name, value] of [['theme', appearance.mode], ['light-theme', appearance.light], ['dark-theme', appearance.dark]]) {
    const input = dialog.querySelector(`[name="${name}"][value="${value}"]`);
    if (input) input.checked = true;
  }
  const summary = dialog.querySelector('[data-action="settings.appearance"] .settings-value');
  if (summary) summary.innerHTML = appearanceSummary(appearance);
  const inUse = modesInUse(appearance.mode);
  for (const section of dialog.querySelectorAll('.theme-cards-section')) {
    const active = inUse.includes(section.querySelector('.theme-cards').dataset.mode);
    section.toggleAttribute('data-in-use', active);
    section.hidden = !active;
  }
}
