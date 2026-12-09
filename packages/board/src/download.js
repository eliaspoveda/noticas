import { copy as t, escapeHTML as e } from './text.js';
import { icon } from './icons.js';

// The download page, at /download on the web: mobile platforms, then desktop ones, each its mark, its name and its
// download, or Coming soon until it has one. A new platform is one entry here and its name in text.js. The Android row offers the
// APK once the build puts one beside the site, and learns its size and version from the noticas-apk meta tags.
const groups = [
  { id: 'mobile', platforms: [{ id: 'android', icon: 'android' }, { id: 'ios', icon: 'apple' }] },
  { id: 'desktop', platforms: [{ id: 'linux', icon: 'linux' }, { id: 'macos', icon: 'apple' }, { id: 'windows', icon: 'windows' }] },
];

export const isDownloadPage = () => /^\/download\/?$/.test(location.pathname);

/** The APK's size in bytes, or null when the site has none; the page only needs to know there is one. */
function apkSize() {
  const size = Number(document.querySelector('meta[name="noticas-apk"]')?.getAttribute('content'));
  return Number.isSafeInteger(size) && size > 0 ? size : null;
}

/** The version the APK says it is, read from it by the build, or null when it couldn't be. */
export const apkVersion = () => document.querySelector('meta[name="noticas-apk-version"]')?.getAttribute('content') || null;

function action(id, apk, version) {
  if (id === 'android' && apk) {
    return `<a class="primary-button download-action" href="./noticas.apk" download="noticas-${e(version.apk ?? version.site)}.apk">
      ${icon('download')}${t.download.downloadApk}</a>${version.apk ? `<span class="download-version">${e(t.download.version(version.apk))}</span>` : ''}`;
  }
  return `<span class="download-soon">${t.download.comingSoon}</span>`;
}

/**
 * @param {{ signedIn: boolean, apk?: number | null }} options
 */
export function downloadPageHTML({ signedIn, apk = apkSize() }) {
  const version = { apk: apkVersion(), site: document.querySelector('meta[name="noticas-version"]')?.getAttribute('content') ?? '' };
  const row = ({ id, icon: mark }) => `<li class="download-platform">
      <h3>${icon(mark)}${t.download.platforms[id]}</h3>
      <div class="download-actions">${action(id, apk, version)}</div>
    </li>`;
  const sections = groups.map(group => `<section class="download-group" aria-labelledby="download-${group.id}">
      <h2 id="download-${group.id}">${t.download.groups[group.id]}</h2>
      <ul class="download-platforms">${group.platforms.map(row).join('')}</ul>
    </section>`).join('');
  return `<header class="landing-header">
    <a class="signin-brand" href="./" aria-label="${t.noticasHome}"><img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas</a>
    ${signedIn ? `<a class="text-button landing-sign-in" href="./">${t.download.openNoticas}</a>`
      : `<button type="button" class="text-button landing-sign-in" data-download-sign-in>${t.signIn}</button>`}
  </header>
  <div class="download-page">
    <h1 tabindex="-1">${t.download.title}</h1>
    ${sections}
  </div>`;
}
