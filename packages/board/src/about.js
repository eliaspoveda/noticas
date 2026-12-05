import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { compactDialogHTML } from './view.js';

export function aboutHTML(dialogOptions) {
  const version = document.querySelector('meta[name="noticas-version"]').content;
  const details = `<dl class="about-details">
    <div><dt>${t.version}</dt><dd data-action="about.version">${e(version)}</dd></div>
    <div><dt>${t.madeBy}</dt><dd>Grupico</dd></div>
    <div><dt>${t.price}</dt><dd>${t.priceNow}</dd></div>
    <div><dt>${t.license}</dt><dd>
      <a href="https://www.gnu.org/licenses/agpl-3.0.html"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.noticasLicense}</a>
    </dd></div>
    <div><dt>${t.sourceCode}</dt><dd>
      <a href="https://github.com/eliaspoveda/noticas"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.sourceCodeLink}</a>
    </dd></div>
  </dl>`;
  return compactDialogHTML(t.aboutNoticas, details, null, dialogOptions);
}
