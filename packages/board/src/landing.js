import { copy as t } from './text.js';
import { icon } from './icons.js';

// Screenshots of the real board with sample tasks, one per theme. Only the visible one loads.
const shot = theme => `<img class="landing-shot-${theme}" src="${new URL(`./landing-board-${theme}.webp`, import.meta.url).href}"
  alt="${t.landingScreenshot}" width="680" height="420" loading="lazy" decoding="async">`;

const brand = '<img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas';
// On the sign-in and create account pages the logo leads back to the landing page.
export const landingHeaderHTML = ({ home = false } = {}) => `<header class="landing-header">
  ${home ? `<a class="signin-brand" href="./" data-landing-home>${brand}</a>` : `<p class="signin-brand">${brand}</p>`}
</header>`;

export const landingIntroHTML = () => `<div class="landing-intro">
  <h1 class="landing-headline">${t.landingHeadline}</h1>
  <ul class="landing-points">${t.landingPoints.map(([title, text]) => `<li>${icon('check')}<span><strong>${title}</strong> ${text}</span></li>`).join('')}</ul>
</div>`;

export const landingScreenshotHTML = () => `<div class="landing-shot">${shot('light')}${shot('dark')}</div>`;
