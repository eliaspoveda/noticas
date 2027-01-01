import { initializeTheme } from './theme.js';
import { applyListWidth } from './list-width.js';
import { applyCategoryTabs, applyCompactCategoryTabs } from './category-tabs.js';
import { applySidebar, applySidebarWidth } from './sidebar.js';

initializeTheme();
applyListWidth();
applyCategoryTabs();
applyCompactCategoryTabs();
applySidebar();
applySidebarWidth();
