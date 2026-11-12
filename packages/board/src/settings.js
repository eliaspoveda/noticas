import { account } from './account.js';
import { icon } from './icons.js';
import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { currentTheme, selectTheme } from './theme.js';
import { accountAvatarHTML, button, compactDialogHTML } from './view.js';

export function accountMenuHTML() {
  const canSwitch = account.hasOtherAccounts?.();
  const content = `<div class="account-menu">
    <div class="account-menu-profile">
      <button type="button" class="account-avatar-edit" data-action="account.avatar"
        aria-label="${t.changeAvatarColour}" aria-haspopup="dialog" aria-controls="editor">
        ${accountAvatarHTML()}
        <span class="account-avatar-pencil" aria-hidden="true">${icon('edit')}</span>
      </button>
      <strong>${e(account.email || t.account)}</strong>
    </div>
    ${account.showSwitcher || account.passwordSync ? `<div class="settings-actions">
      ${account.showSwitcher ? button('account.switch', canSwitch ? t.switchAccount : t.addAccount, null, '',
        `aria-haspopup="dialog"${canSwitch ? '' : ' data-add-account'}`) : ''}
      ${account.passwordSync ? button('account.recoveryCode', t.recoveryCode, null, '', 'aria-haspopup="dialog"') : ''}
    </div>` : ''}
    ${account.signOut || account.deleteAccount ? `<div class="settings-actions">
      ${account.signOut ? button('account.signOut', t.signOut, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.deleteAccount ? button('account.delete', t.deleteAccount, null, 'danger-text', 'aria-haspopup="dialog"') : ''}
    </div>` : ''}
  </div>`;
  return compactDialogHTML(t.account, content, null, { headerClose: true });
}

const colourAction = name => name === 'avatar' ? 'account.avatar' : 'settings.highlight';

export function settingsHTML({ hasRecoveryCopies, haptics }) {
  const highlight = document.documentElement.dataset.highlight;
  const content = `<div class="settings-page">
    <section class="settings-actions">
      <h3>${t.appearance}</h3>
      <button type="button" data-action="settings.theme" aria-haspopup="dialog">
        <span>${t.theme}</span>
        <span class="settings-value" id="settings-theme-value">${t.themes[currentTheme()]}</span>
      </button>
      <button type="button" data-action="settings.highlight" aria-haspopup="dialog">
        <span>${t.highlightColour}</span>
        <span class="settings-value" data-settings-colour="highlight">${t.colours[highlight] || t.colours.yellow}</span>
      </button>
    </section>
    <section class="settings-actions">
      <h3>${t.backups}</h3>
      ${button('backup.export', t.exportBackup)}
      <small id="backup-export-error" class="danger-text" role="alert" hidden></small>
      ${button('backup.restore', t.restoreFromBackup, null, '', 'aria-haspopup="dialog"')}
      ${hasRecoveryCopies ? button('backup.recovery', t.recoveryCopies, null, '', 'aria-haspopup="dialog"') : ''}
    </section>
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
  return compactDialogHTML(t.settings, content, null, { headerClose: true });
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
    openPanel(colourAction(name), compactDialogHTML(label, content, null, { headerBack: true }));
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
