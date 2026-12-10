import { landingHeaderHTML, landingIntroHTML } from './src/landing.js';
import { downloadPageHTML } from './src/download.js';
import { copy as t } from './src/text.js';

// The landing and download pages are drawn by scripts, so search engines and link previews that don't run them would
// see only a page's title and description. The hosted build writes a copy of the page into a noscript in #app: it is
// in the HTML for anyone who reads it, shows in place of the startup screen when scripts are off, and is never drawn
// when they run, so signed-in people still go straight to their board. The copy leaves out what needs scripts.
const pages = {
  home: () => `${landingHeaderHTML({ signIn: false })}<div class="landing-layout"><div class="landing-copy">
      ${landingIntroHTML()}
      <p class="landing-no-script">${t.needsJavaScript}</p>
    </div></div>`,
  /** @param {{ url: string, version: string } | null} apk */
  download: apk => downloadPageHTML({ signedIn: false, apk, signIn: false }),
};

/**
 * @param {string} html The app's shell. @param {'home' | 'download'} page
 * @param {{ url: string, version: string } | null} [apk] The Android release the download page offers.
 */
export function withStaticPage(html, page, apk = null) {
  const marker = '  <div id="app">\n';
  if (!html.includes(marker)) throw new Error('The shell has no #app for the page’s copy.');
  return html.replace(marker, `${marker}    <noscript><div class="signin-page signin-landing">
    ${pages[page](apk)}
    </div></noscript>\n`);
}
