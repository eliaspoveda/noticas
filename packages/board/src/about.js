import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { compactDialogHTML } from './view.js';

export function aboutHTML(dialogOptions) {
  const version = document.querySelector('meta[name="noticas-version"]').content;
  // The Android app opens links in the browser itself; on the web they open in a new tab.
  const newTab = isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"';
  const details = `<dl class="about-details">
    <div><dt>${t.version}</dt><dd data-action="about.version">${e(version)}</dd></div>
    <div><dt>${t.madeBy}</dt><dd><a href="https://grupico.com"${newTab}>Grupico</a></dd></div>
    <div><dt>${t.price}</dt><dd>${t.priceNow}</dd></div>
    <div><dt>${t.license}</dt><dd>
      <a href="https://www.gnu.org/licenses/agpl-3.0.html"${newTab}>${t.noticasLicense}</a>
    </dd></div>
    <div><dt>${t.sourceCode}</dt><dd>
      <a href="https://github.com/eliaspoveda/noticas"${newTab}>${t.sourceCodeLink}</a>
    </dd></div>
  </dl>`;
  return compactDialogHTML(t.aboutNoticas, details, null, dialogOptions);
}
