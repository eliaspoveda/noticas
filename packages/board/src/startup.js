import { showRecovery } from './recovery.js';

const app = /** @type {HTMLElement} */ (document.querySelector('#app'));
const authenticated = document.querySelector('script[data-authenticated]');

try {
  await import('./init-chrome.js');
  if (authenticated) await import('./auth.js');
  else await import('./app.js');
} catch (error) {
  showRecovery(app, 'startup');
  console.error(error);
}
