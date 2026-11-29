import { account } from './account.js';
import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { currentPalette, currentTheme, selectPalette, selectTheme } from './theme.js';
import { icon } from './icons.js';
import { accountAvatarHTML, button, compactDialogHTML } from './view.js';

const themeIcons = { auto: 'monitor', light: 'sun', dark: 'moon' };

export function accountMenuHTML() {
  const content = `<div class="settings-page">
    ${account.email ? `<section class="settings-identity">
      ${accountAvatarHTML()}
      <span><small>${t.signedInAs}</small><strong>${e(account.email)}</strong></span>
    </section>` : ''}
    <section class="settings-actions">
      ${account.changePassword ? button('account.changePassword', t.changePassword, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.requestEmailChange ? button('account.changeEmail', account.emailChangeUnfinished ? t.finishEmailChange : t.changeEmail,
        null, account.emailChangeUnfinished ? 'danger-text' : '', 'aria-haspopup="dialog"') : ''}
      ${button('account.recoveryCode', t.recoveryCode, null, '', 'aria-haspopup="dialog"')}
    </section>
    ${account.signOut || account.deleteAccount ? `<section class="settings-actions">
      ${account.signOut ? button('account.signOut', t.signOut, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.deleteAccount ? button('account.delete', t.deleteAccount, null, 'danger-text', 'aria-haspopup="dialog"') : ''}
    </section>` : ''}
  </div>`;
  return compactDialogHTML(t.accountTitle, content, null, { headerBack: true });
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
      <div class="settings-theme">
        <span id="theme-label">${t.theme}</span>
        <div id="theme-picker" class="theme-picker" role="radiogroup" aria-labelledby="theme-label">
          ${Object.keys(themeIcons).map(theme => `<label class="theme-option" data-tooltip="${t.themes[theme]}">
            <input type="radio" name="theme" value="${theme}" class="sr-only" aria-label="${t.themes[theme]}"${theme === currentTheme() ? ' checked' : ''}>
            ${icon(themeIcons[theme])}
          </label>`).join('')}
        </div>
      </div>
      <div class="settings-palette">
        <span id="palette-label">${t.palette}</span>
        <div id="palette-picker" class="palette-picker" role="radiogroup" aria-labelledby="palette-label">
          ${Object.keys(t.palettes).map(palette => `<label class="palette-option">
            <input type="radio" name="palette" value="${palette}" class="sr-only"${palette === currentPalette() ? ' checked' : ''}>
            <span class="palette-swatch" data-palette="${palette}" aria-hidden="true"><i></i></span>
            ${t.palettes[palette]}
          </label>`).join('')}
        </div>
      </div>
      <p class="theme-status danger-text" role="status"></p>
    </section>
    <section class="settings-actions">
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

export function attachThemePicker(dialog) {
  const status = dialog.querySelector('.theme-status');
  dialog.querySelector('#theme-picker').onchange = ({ target }) => {
    selectTheme(target.value, target.closest('.theme-option'), saved => {
      status.textContent = saved ? '' : t.themeSaveFailed;
    });
  };
  dialog.querySelector('#palette-picker').onchange = ({ target }) => {
    selectPalette(target.value, target.closest('.palette-option'), saved => {
      status.textContent = saved ? '' : t.paletteSaveFailed;
    });
  };
}

export function updateSettingsTheme(dialog) {
  if (!dialog.open) return;
  for (const input of [dialog.querySelector(`[name="theme"][value="${currentTheme()}"]`),
    dialog.querySelector(`[name="palette"][value="${currentPalette()}"]`)]) {
    if (input) input.checked = true;
  }
}
