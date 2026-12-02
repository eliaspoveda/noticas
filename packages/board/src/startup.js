import { showRecovery } from './recovery.js';

const app = document.querySelector('#app');
const authenticated = document.querySelector('script[data-authenticated]');

try {
  const { initializeTheme } = await import('./theme.js');
  initializeTheme();
  (await import('./list-width.js')).applyListWidth();
  (await import('./sidebar.js')).applySidebar();
  if (authenticated) await import('./auth.js');
  else await import('./app.js');
} catch (error) {
  showRecovery(app, 'startup');
  console.error(error);
}
