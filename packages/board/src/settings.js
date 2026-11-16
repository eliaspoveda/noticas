import { account } from './account.js';
import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { currentTheme, selectTheme } from './theme.js';
import { accountAvatarHTML, button, compactDialogHTML } from './view.js';

export function accountMenuHTML() {
  const canSwitch = account.hasOtherAccounts?.();
  const content = `<div class="settings-page">
    <section class="settings-actions">
      ${account.showSwitcher ? button('account.switch', canSwitch ? t.switchAccount : t.addAccount, null, '',
        `aria-haspopup="dialog"${canSwitch ? '' : ' data-add-account'}`) : ''}
      ${button('account.recoveryCode', t.recoveryCode, null, '', 'aria-haspopup="dialog"')}
    </section>
    ${account.signOut || account.deleteAccount ? `<section class="settings-actions">
      ${account.signOut ? button('account.signOut', t.signOut, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.deleteAccount ? button('account.delete', t.deleteAccount, null, 'danger-text', 'aria-haspopup="dialog"') : ''}
    </section>` : ''}
  </div>`;
  return compactDialogHTML(t.account, content, null, { headerBack: true });
}

export function settingsHTML({ hasRecoveryCopies, haptics }) {
  const content = `<div class="settings-page">
    ${account.id ? `<section class="settings-actions">
      <button type="button" class="settings-profile" data-action="account.menu" aria-haspopup="dialog"
        aria-label="${e(account.email ? `${t.account}, ${account.email}` : t.account)}">
        ${accountAvatarHTML()}
        <strong>${e(account.email || t.account)}</strong>
      </button>
    </section>` : ''}
    <section class="settings-actions">
      <h3>${t.appearance}</h3>
      <button type="button" data-action="settings.theme" aria-haspopup="dialog">
        <span>${t.theme}</span>
        <span class="settings-value" id="settings-theme-value">${t.themes[currentTheme()]}</span>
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
      ${account.client ? button('workspace.refresh', t.refreshLists) : ''}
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
