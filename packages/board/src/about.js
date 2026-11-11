import { isAndroid } from './platform.js';
import { copy as t, escapeHTML as e } from './text.js';
import { compactDialogHTML } from './view.js';

export function aboutHTML({ headerBack = false } = {}) {
  const version = document.querySelector('meta[name="noticas-version"]').content;
  const content = `<dl class="about-details">
    <div><dt>${t.version}</dt><dd>${e(version)}</dd></div>
    <div><dt>${t.madeBy}</dt><dd>Grupico</dd></div>
    <div><dt>${t.license}</dt><dd>
      <a href="https://polyformproject.org/licenses/noncommercial/1.0.0"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.noticasLicense}</a>
    </dd></div>
  </dl>`;
  return compactDialogHTML(t.aboutNoticas, content, null, {
    headerBack, headerClose: !headerBack, titleId: headerBack ? 'dialog-title' : 'signin-about-title',
  });
}
