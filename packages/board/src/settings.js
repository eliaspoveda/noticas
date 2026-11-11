import { account } from './account.js';
import { icon } from './icons.js';
import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { button, compactDialogHTML } from './view.js';

export function settingsHTML({ hasSync, haptics }) {
  const content = `<div class="settings-content">
    <div class="settings-actions">
      ${hasSync ? `<button type="button" data-action="sync" aria-haspopup="dialog"
        aria-labelledby="settings-sync-label" aria-describedby="settings-sync-status">
        <span id="settings-sync-label">${t.sync}</span>
        <span class="settings-sync-status">${icon('check')}<span id="settings-sync-status" role="status"></span></span>
      </button>` : ''}
      ${button('backup.export', t.exportBackup)}
      ${button('backup.restore', t.restoreBackup, null, '', 'aria-haspopup="dialog"')}
    </div>
    <div class="settings-actions">
      ${button('settings.highlight', t.highlightColour, null, '', 'aria-haspopup="dialog"')}
      ${account.id ? button('settings.avatar', t.avatarColour, null, '', 'aria-haspopup="dialog"') : ''}
      ${isAndroid ? `<label class="settings-haptics">
        <span><span id="haptics-label">${t.haptics}</span><small id="haptics-description">${t.hapticsDetail}</small></span>
        <input type="checkbox" role="switch" id="haptics-toggle" class="sr-only" aria-labelledby="haptics-label"
          aria-describedby="haptics-description" ${haptics ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>` : ''}
    </div>
    ${account.showSwitcher || account.signOut ? `<div class="settings-actions">
      ${account.showSwitcher ? button('account.switch', t.switchAccount, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.signOut ? button('account.signOut', t.signOut) : ''}
    </div>` : ''}
  </div>`;
  return compactDialogHTML(t.settings, content, null, { hideTitle: true });
}

export function updateSettingsSync(dialog, { mode, label }) {
  const control = dialog.open && dialog.querySelector('.settings-content [data-action="sync"]');
  if (!control) return;
  if (control.dataset.mode !== mode) control.dataset.mode = mode;
  const status = control.querySelector('[role="status"]');
  if (status.textContent !== label) status.textContent = label;
}

export function positionSettings(dialog, trigger) {
  if (!trigger) return;
  const { bottom, right } = trigger.getBoundingClientRect();
  dialog.style.setProperty('--settings-top', `${Math.min(bottom + 6, innerHeight / 2)}px`);
  dialog.style.setProperty('--settings-right', `${Math.max(12, innerWidth - right)}px`);
}

function colourPickerHTML(name, selected) {
  const options = Object.entries(t.colours).map(([colour, colourLabel]) => `<label class="colour-option" data-highlight="${colour}">
    <input type="radio" class="sr-only" name="${name}-colour" value="${colour}"
      aria-label="${e(colourLabel)}"${colour === selected ? ' checked' : ''}>
    <span class="colour-swatch" aria-hidden="true">${icon('check')}</span>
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
