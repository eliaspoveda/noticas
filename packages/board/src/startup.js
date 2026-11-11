import { initializeTheme } from './theme.js';

const app = document.querySelector('#app');
const authenticated = document.querySelector('script[data-authenticated]');

try {
  initializeTheme();
  if (authenticated) await import('./auth.js');
  else await import('./app.js');
} catch (error) {
  app.innerHTML = '<main id="main" class="signin-page" tabindex="-1"><p role="alert">Noticas couldn’t start. <a href="">Reload Noticas</a></p></main>';
  console.error(error);
}
