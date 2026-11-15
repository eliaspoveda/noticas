import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { compactDialogHTML } from './view.js';

export function aboutHTML(dialogOptions) {
  const version = document.querySelector('meta[name="noticas-version"]').content;
  const details = `<dl class="about-details">
    <div><dt>${t.version}</dt><dd>${e(version)}</dd></div>
    <div><dt>${t.madeBy}</dt><dd>Grupico</dd></div>
    <div><dt>${t.license}</dt><dd>
      <a href="https://polyformproject.org/licenses/noncommercial/1.0.0"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.noticasLicense}</a>
    </dd></div>
  </dl>`;
  return compactDialogHTML(t.aboutNoticas, details, null, dialogOptions);
}
