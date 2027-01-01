import { account } from './account.js';
import { isAndroid } from './platform.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { androidUpdate } from './android-update.js';
import { icon } from './icons.js';
import { button, compactDialogHTML } from './dialog-shell.js';
import { changes } from './changelog.js';
import { changesHTML } from './whats-new.js';
import { showIdsEnabled } from './item-ids.js';

/** @param {import('./dialog-shell.js').DialogOptions} [dialogOptions] @param {{ showIdsToggle?: boolean }} [options] */
export function aboutHTML(dialogOptions, { showIdsToggle = true } = {}) {
  const version = /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="noticas-version"]'))?.content ?? '';
  const update = isAndroid ? androidUpdate() : null;
  // The Android app opens links in the browser itself; on the web they open in a new tab.
  const newTab = isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"';
  const showDownload = Boolean(account.id || account.localMode);
  const actions = (changes.length ? button('about.whatsNew', t.whatsNew, null, '', 'aria-haspopup="dialog"') : '')
    + (showDownload ? `<button type="button" data-action="settings.download">
      <span>${t.getTheApp}</span><span class="settings-value settings-download">${icon('download')}</span>
    </button>` : '');
  const showIds = !isAndroid && showIdsToggle ? `<section class="settings-actions desktop-only-setting">
      <label class="settings-toggle">
        <span id="show-ids-label">${t.showIds}</span>
        <input type="checkbox" role="switch" id="show-ids-toggle" class="sr-only" aria-labelledby="show-ids-label" ${showIdsEnabled() ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>
      <p class="show-ids-status theme-status danger-text" role="status"></p>
    </section>` : '';
  const details = `<div class="settings-page about-page">
    <section>
      <dl class="about-details">
        <div><dt>${t.version}</dt><dd>${e(version)}</dd></div>${update ? `
        <div><dt>${t.newVersion}</dt><dd><a href="${e(update.url)}">${e(p.androidUpdate(update.version))}</a></dd></div>` : ''}
        <div><dt>${t.madeBy}</dt><dd><a href="https://grupico.com"${newTab}>Grupico</a></dd></div>
        <div><dt>${t.price}</dt><dd>${t.priceNow}</dd></div>
        <div><dt>${t.license}</dt><dd>
          <a href="https://www.gnu.org/licenses/agpl-3.0.html"${newTab}>${t.noticasLicense}</a>
        </dd></div>
        <div><dt>${t.sourceCode}</dt><dd>
          <a href="https://github.com/eliaspoveda/noticas"${newTab}>${t.sourceCodeLink}</a>
        </dd></div>
      </dl>
    </section>${actions ? `
    <section class="settings-actions">${actions}</section>` : ''}${showIds ? `
    ${showIds}` : ''}
  </div>`;
  return compactDialogHTML(t.aboutNoticas, details, null, dialogOptions);
}

/** @param {import('./dialog-shell.js').DialogOptions} [dialogOptions] */
export function aboutWhatsNewHTML(dialogOptions) {
  return compactDialogHTML(t.whatsNew, changesHTML(changes), null, dialogOptions);
}
