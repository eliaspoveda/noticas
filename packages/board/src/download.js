import { copy as t, escapeHTML as e } from './text.js';
import { icon } from './icons.js';

// The download page, at /download on the web: mobile platforms, then desktop ones, each its mark, its name and its
// download, or Coming soon until it has one. A new platform is one entry here and its name in text.js. The Android row offers the
// latest release on GitHub, whose address and version the build writes into the noticas-apk meta tags.
/**
 * @typedef {'mobile' | 'desktop'} GroupId
 * @typedef {'android' | 'ios' | 'macos' | 'windows' | 'linux'} PlatformId
 * @typedef {{ id: PlatformId, icon: string }} Platform
 * @typedef {{ id: GroupId, platforms: Platform[] }} PlatformGroup
 */

/** @type {PlatformGroup[]} */
const groups = [
  { id: 'mobile', platforms: [{ id: 'android', icon: 'android' }, { id: 'ios', icon: 'apple' }] },
  { id: 'desktop', platforms: [{ id: 'linux', icon: 'linux' }, { id: 'macos', icon: 'apple' }, { id: 'windows', icon: 'windows' }] },
];

export const isDownloadPage = () => /^\/download\/?$/.test(location.pathname);

/** @param {string} name */
const meta = name => document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') || null;

/** The latest Android release: where GitHub serves its APK, and its version. Null when there is none. */
export function androidRelease() {
  const url = meta('noticas-apk'), version = meta('noticas-apk-version');
  return url?.startsWith('https://github.com/') && version ? { url, version } : null;
}

/** @param {string} id @param {{ url: string, version: string } | null} apk */
function action(id, apk) {
  if (id === 'android' && apk) {
    return `<a class="primary-button is-solid download-action" href="${e(apk.url)}">
      ${icon('download')}${t.download.downloadApk}</a><span class="download-version">${e(t.download.version(apk.version))}</span>`;
  }
  return `<span class="download-soon">${t.download.comingSoon}</span>`;
}

/**
 * @param {{ signedIn: boolean, apk?: { url: string, version: string } | null, signIn?: boolean }} options Without
 *   signIn, as in the copy the build writes for visitors without scripts, the header has no Sign in.
 */
export function downloadPageHTML({ signedIn, apk = androidRelease(), signIn = true }) {
  /** @param {Platform} platform */
  const row = ({ id, icon: mark }) => `<li class="download-platform">
      <h3>${icon(mark)}${t.download.platforms[id]}</h3>
      <div class="download-actions">${action(id, apk)}</div>
    </li>`;
  const sections = groups.map(group => `<section class="download-group" aria-labelledby="download-${group.id}">
      <h2 id="download-${group.id}">${t.download.groups[group.id]}</h2>
      <ul class="download-platforms">${group.platforms.map(row).join('')}</ul>
    </section>`).join('');
  return `<header class="landing-header">
    <a class="signin-brand" href="./" aria-label="${t.noticasHome}"><img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas</a>
    ${signedIn ? `<a class="text-button landing-sign-in" href="./">${t.download.openNoticas}</a>`
      : signIn ? `<button type="button" class="text-button landing-sign-in" data-download-sign-in>${t.signIn}</button>` : ''}
  </header>
  <div class="download-page">
    <h1 tabindex="-1">${t.download.title}</h1>
    ${sections}
  </div>`;
}
