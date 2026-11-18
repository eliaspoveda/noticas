import { copy as t } from './text.js';

// Screenshots of the real board with sample tasks, one per theme. Only the visible one loads.
const shot = theme => `<img class="landing-shot-${theme}" src="${new URL(`./landing-board-${theme}.webp`, import.meta.url).href}"
  alt="${t.landingScreenshot}" width="680" height="420" loading="lazy" decoding="async">`;

export const landingHeaderHTML = () => `<header class="landing-header">
  <p class="signin-brand"><img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas</p>
</header>`;

export const landingIntroHTML = () => `<div class="landing-intro">
  <h1 class="landing-headline">${t.landingHeadline}</h1>
  <ul class="landing-points">${t.landingPoints.map(([title, text]) => `<li><strong>${title}</strong> ${text}</li>`).join('')}</ul>
</div>`;

export const landingScreenshotHTML = () => `<div class="landing-shot">${shot('light')}${shot('dark')}</div>`;
