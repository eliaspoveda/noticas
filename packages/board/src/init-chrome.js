import { initializeTheme } from './theme.js';
import { applyListWidth } from './list-width.js';
import { applySidebar, applySidebarWidth } from './sidebar.js';
import { applyTopbar } from './topbar.js';

initializeTheme();
applyListWidth();
applySidebar();
applySidebarWidth();
applyTopbar();
