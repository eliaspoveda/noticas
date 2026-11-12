import { account } from './account.js';
import { icon } from './icons.js';
import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { currentTheme, selectTheme } from './theme.js';
import { accountAvatarHTML, button, compactDialogHTML } from './view.js';

function syncButton(status) {
  if (!status) return '';
  return `<button type="button" data-action="sync" data-mode="${e(status.mode)}" aria-haspopup="dialog"
    aria-labelledby="settings-sync-label" aria-describedby="settings-sync-status">
    <span id="settings-sync-label">${t.syncStatus}</span>
    <span class="settings-sync-status">${icon('check')}<span id="settings-sync-status" role="status">${e(status.label)}</span></span>
  </button>`;
}

export function accountMenuHTML() {
  const canSwitch = account.hasOtherAccounts?.();
  const content = `<div class="account-menu">
    <div class="account-menu-profile">
      ${accountAvatarHTML()}
      <strong>${e(account.email || t.account)}</strong>
    </div>
    <div class="settings-actions">
      ${account.showSwitcher ? button('account.switch', canSwitch ? t.switchAccount : t.addAccount, null, '',
        `aria-haspopup="dialog"${canSwitch ? '' : ' data-add-account'}`) : ''}
      ${button('settings.page', t.settings, null, '', 'aria-haspopup="dialog"')}
    </div>
    ${account.signOut ? `<div class="settings-actions">${button('account.signOut', t.signOut, null, '', 'aria-haspopup="dialog"')}</div>` : ''}
  </div>`;
  return compactDialogHTML(t.account, content, null, { headerClose: true });
}

function colourRow(name, label) {
  const colour = document.documentElement.dataset[name];
  return `<button type="button" data-action="settings.${name}" aria-haspopup="dialog">
    <span>${label}</span><span class="settings-value" data-settings-colour="${name}">${t.colours[colour] || t.colours.yellow}</span>
  </button>`;
}

export function settingsHTML({ syncStatus, haptics, fromAvatar }) {
  const content = `<div class="settings-page">
    <section class="settings-actions">
      <h3>${t.appearance}</h3>
      <button type="button" data-action="settings.theme" aria-haspopup="dialog">
        <span>${t.theme}</span>
        <span class="settings-value" id="settings-theme-value">${t.themes[currentTheme()]}</span>
      </button>
      ${colourRow('highlight', t.highlightColour)}
    </section>
    <section class="settings-actions">
      <h3>${t.backups}</h3>
      ${button('backup.export', t.exportBackup)}
      ${button('backup.restore', t.restoreFromBackup, null, '', 'aria-haspopup="dialog"')}
    </section>
    ${account.id ? `<section class="settings-actions">
      <h3>${t.accountSettings}</h3>
      <div class="settings-account-email"><span>${t.email}</span><span class="settings-value">${e(account.email || t.account)}</span></div>
      ${colourRow('avatar', t.avatarColour)}
      ${syncButton(syncStatus)}
      ${account.passwordSync ? button('settings.recoveryCode', t.recoveryCode, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.deleteAccount ? button('account.delete', t.deleteAccount, null, 'danger-text', 'aria-haspopup="dialog"') : ''}
    </section>` : ''}
    ${isAndroid ? `<section class="settings-actions">
      <h3>${t.deviceSettings}</h3>
      <label class="settings-haptics">
        <span><span id="haptics-label">${t.haptics}</span><small id="haptics-description">${t.hapticsDetail}</small></span>
        <input type="checkbox" role="switch" id="haptics-toggle" class="sr-only" aria-labelledby="haptics-label"
          aria-describedby="haptics-description" ${haptics ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>
    </section>` : ''}
    <footer class="settings-actions">
      ${button('settings.about', t.about, null, '', 'aria-haspopup="dialog"')}
    </footer>
  </div>`;
  return compactDialogHTML(t.settings, content, null, { headerBack: fromAvatar, headerClose: true });
}

export function updateSettingsSync(dialog, { mode, label }) {
  const control = dialog.open && dialog.querySelector('[data-action="sync"][data-mode]');
  if (!control) return;
  if (control.dataset.mode !== mode) control.dataset.mode = mode;
  const status = control.querySelector('[role="status"]');
  if (status.textContent !== label) status.textContent = label;
}

export function positionAccountPanel(dialog, trigger) {
  if (trigger) {
    const { bottom, right } = trigger.getBoundingClientRect();
    dialog.style.setProperty('--account-panel-top', `${Math.min(bottom + 6, innerHeight / 2)}px`);
    dialog.style.setProperty('--account-panel-right', `${Math.max(12, innerWidth - right)}px`);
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

export function showThemeSettings(dialog, openPanel) {
  const options = Object.entries(t.themes).map(([theme, label]) => `<label class="theme-option">
    <input type="radio" name="theme" value="${theme}"${theme === currentTheme() ? ' checked' : ''}>
    ${label}
  </label>`).join('');
  const content = `<div class="settings-content">
    <div id="theme-picker" role="radiogroup" aria-labelledby="dialog-title">${options}</div>
    <p class="theme-status danger-text" role="status"></p>
  </div>`;
  openPanel('settings.theme', compactDialogHTML(t.theme, content, null, { headerBack: true }));
  dialog.querySelector('#dialog-title').focus();
  const status = dialog.querySelector('.theme-status');
  dialog.querySelector('#theme-picker').onchange = ({ target }) => {
    selectTheme(target.value, target, saved => { status.textContent = saved ? '' : t.themeSaveFailed; });
  };
}

export function updateSettingsTheme(dialog) {
  if (!dialog.open) return;
  const value = dialog.querySelector('#settings-theme-value');
  if (value) value.textContent = t.themes[currentTheme()];
  const input = dialog.querySelector(`[name="theme"][value="${currentTheme()}"]`);
  if (input) input.checked = true;
}

function colourPickerHTML(name, selected) {
  const options = Object.entries(t.colours).map(([colour, colourLabel]) => `<label class="colour-option" data-highlight="${colour}">
    <input type="radio" class="sr-only" name="${name}-colour" value="${colour}"${colour === selected ? ' checked' : ''}>
    <span class="colour-swatch" aria-hidden="true">${icon('check')}</span>
    <span class="colour-name">${e(colourLabel)}</span>
  </label>`).join('');
  return `<div id="${name}-picker">
    <div class="colour-options" role="radiogroup" aria-labelledby="dialog-title">${options}</div>
    <p class="colour-status danger-text" role="status"></p>
  </div>`;
}

export function createColourSettings(dialog, storage) {
  const preferences = {
    highlight: { key: 'noticas.highlight.v1', label: t.highlightColour, saveFailed: t.highlightSaveFailed },
  };
  if (account.id) {
    preferences.avatar = {
      key: `noticas.account.${account.id}.avatar-colour`, label: t.avatarColour, saveFailed: t.avatarSaveFailed,
    };
  }
  const root = document.documentElement;

  function apply(name, colour) {
    if (root.dataset[name] !== colour) root.dataset[name] = colour;
    if (!dialog.open) return;
    const value = dialog.querySelector(`[data-settings-colour="${name}"]`);
    if (value) value.textContent = t.colours[colour];
    const input = dialog.querySelector(`[name="${name}-colour"][value="${colour}"]`);
    if (input) input.checked = true;
  }

  function restore(changedKey = null) {
    for (const [name, { key }] of Object.entries(preferences)) {
      if (changedKey !== null && changedKey !== key) continue;
      let colour;
      try { colour = storage.getItem(key); } catch { /* Use the default when storage is unavailable. */ }
      apply(name, Object.hasOwn(t.colours, colour) ? colour : 'yellow');
    }
  }

  function show(name, openPanel) {
    const { key, label, saveFailed } = preferences[name];
    const content = `<div class="settings-content">${colourPickerHTML(name, root.dataset[name])}</div>`;
    openPanel(`settings.${name}`, compactDialogHTML(label, content, null, { headerBack: true }));
    dialog.querySelector('#dialog-title').focus();
    const picker = dialog.querySelector(`#${name}-picker`);
    const status = picker.querySelector('.colour-status');
    picker.onchange = ({ target }) => {
      apply(name, target.value);
      try {
        storage.setItem(key, target.value);
        status.textContent = '';
      } catch {
        status.textContent = saveFailed;
      }
    };
  }

  return { restore, show };
}
