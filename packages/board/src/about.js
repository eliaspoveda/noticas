import { isAndroid } from './platform.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { androidUpdate } from './android-update.js';
import { compactDialogHTML } from './view.js';
import { changes } from './changelog.js';
import { changesHTML } from './whats-new.js';

export function aboutHTML(dialogOptions) {
  const version = document.querySelector('meta[name="noticas-version"]').content;
  // The Android app opens links in the browser itself; on the web they open in a new tab.
  const newTab = isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"';
  const details = `<dl class="about-details">
    <div><dt>${t.version}</dt><dd>${e(version)}</dd></div>${isAndroid && androidUpdate() ? `
    <div><dt>${t.newVersion}</dt><dd><a href="${e(androidUpdate().url)}">${e(p.androidUpdate(androidUpdate().version))}</a></dd></div>` : ''}
    <div><dt>${t.madeBy}</dt><dd><a href="https://grupico.com"${newTab}>Grupico</a></dd></div>
    <div><dt>${t.price}</dt><dd>${t.priceNow}</dd></div>
    <div><dt>${t.license}</dt><dd>
      <a href="https://www.gnu.org/licenses/agpl-3.0.html"${newTab}>${t.noticasLicense}</a>
    </dd></div>
    <div><dt>${t.sourceCode}</dt><dd>
      <a href="https://github.com/eliaspoveda/noticas"${newTab}>${t.sourceCodeLink}</a>
    </dd></div>
  </dl>${changes.length ? `
  <section class="about-changes" aria-labelledby="about-changes-title">
    <h3 id="about-changes-title">${t.whatsNew}</h3>
    ${changesHTML(changes)}
  </section>` : ''}`;
  return compactDialogHTML(t.aboutNoticas, details, null, dialogOptions);
}
