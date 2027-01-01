import { initialState } from './core.js';
import { copy as t } from './text.js';
import { colorThemes, currentAppearance, isOmarchyTheme, selectColorTheme, selectMode } from './theme.js';
import { icon } from './icons.js';
import { sampleBoardHTML } from './landing.js';
import { prefersReducedMotion } from './motion.js';

/**
 * @import { ColorScheme, ColorTheme, ThemeMode } from './theme.js'
 * @import { Workspace } from './core.js'
 */

// A new account's first board greets them once with a full-screen welcome in two steps:
// 1. Make it yours (live mode + Noticas theme picker, over the landing page's sample board in the theme picked)
// 2. Coming from another app? (direct Google Tasks & Google Keep import)
// It stays away once seen/skipped on this device, or once the account already has a few own items or shared lists.
export const WELCOME_MAX_OWN_ITEMS = 3;

/** @param {string} owner */
const seenKey = owner => `noticas.account.${owner}.welcome-seen`;

/** @type {{ owner: string, ids: Set<string> } | null} */
let cachedStarter = null;

/** @param {string} owner */
function starterItemIds(owner) {
  if (cachedStarter?.owner === owner) return cachedStarter.ids;
  const ids = new Set();
  for (const cat of initialState(owner).categories) {
    for (const list of cat.lists) {
      for (const task of list.tasks) ids.add(task.id);
    }
  }
  cachedStarter = { owner, ids };
  return ids;
}

/** @param {string} owner */
function wasSeen(owner) {
  try { return localStorage.getItem(seenKey(owner)) !== null; }
  catch { return true; } // Without storage the welcome couldn’t stay dismissed, so don’t show it.
}

/** @param {string} owner */
export function markWelcomeSeen(owner) {
  if (!owner) return;
  try { localStorage.setItem(seenKey(owner), new Date().toISOString()); }
  catch { /* It stays hidden until the app reloads. */ }
}

/**
 * Counts tasks and notes in the workspace that were not part of the account's seeded starter board.
 * @param {Workspace | null | undefined} state
 * @param {string} owner
 */
export function ownItemCount(state, owner) {
  if (!state?.categories) return 0;
  const starter = starterItemIds(owner);
  let count = 0;
  for (const cat of state.categories) {
    for (const list of cat.lists) {
      for (const task of list.tasks) {
        if (!starter.has(task.id)) count += 1;
      }
    }
  }
  return count;
}

/** @param {{ state: Workspace | null | undefined, owner: string | null | undefined, seen?: boolean }} options */
export function welcomeDue({ state, owner, seen }) {
  if (!owner || !state?.categories) return false;
  if (seen ?? wasSeen(owner)) return false;
  for (const cat of state.categories) {
    if (cat.sharedCategoryId) return false;
    for (const list of cat.lists) {
      if (list.sharedId) return false;
    }
  }
  return ownItemCount(state, owner) < WELCOME_MAX_OWN_ITEMS;
}

const modeIcons = /** @type {const} */ ({ auto: 'monitor', light: 'sun', dark: 'moon' });

/** @param {ThemeMode} mode @returns {ColorScheme[]} */
const modesInUse = mode => mode === 'auto' ? ['light', 'dark'] : [mode];

/** @param {ColorScheme} scheme @param {ColorTheme} chosen @param {boolean} visible */
function themeSectionMarkup(scheme, chosen, visible) {
  const themes = /** @type {ColorTheme[]} */ (colorThemes[scheme]).filter(theme => !isOmarchyTheme(theme));
  return `<section class="theme-cards-section" data-scheme="${scheme}"${visible ? ' data-in-use' : ' hidden'}>
    <h4 class="theme-cards-heading">${icon(modeIcons[scheme])}${t.modes[scheme]}</h4>
    <div class="theme-cards" data-mode="${scheme}" role="radiogroup" aria-label="${t.modes[scheme]} ${t.themes}">
      ${themes.map(theme => `<label class="theme-card">
        <input type="radio" name="welcome-${scheme}-theme" value="${theme}" class="sr-only"${theme === chosen ? ' checked' : ''}>
        <span class="theme-preview" data-palette="${theme}" aria-hidden="true">
          <span class="theme-preview-list"><i class="theme-preview-add"></i><i></i><i></i></span>
        </span>
        <span>${t.colorThemes[theme]}</span>
      </label>`).join('')}
    </div>
  </section>`;
}

/**
 * @param {{
 *   doc?: Document,
 *   owner: () => string | null | undefined,
 *   canShow: () => boolean,
 *   state: () => Workspace | null | undefined,
 *   openGoogleTasks: (callbacks: { onImported: () => void, onClosed: () => void }) => void,
 *   openGoogleKeep: (callbacks: { onImported: () => void, onClosed: () => void }) => void,
 *   onClose?: () => void,
 * }} options
 */
export function createWelcomeFlow({ doc = document, owner, canShow, state, openGoogleTasks, openGoogleKeep, onClose = () => {} }) {
  /** @type {HTMLDialogElement | null} */
  let dlg = null;
  let step = 0;
  let handled = false;

  function ensureDialog() {
    if (dlg) return dlg;
    dlg = doc.createElement('dialog');
    dlg.id = 'welcome-dialog';
    dlg.className = 'welcome-dialog';
    dlg.setAttribute('aria-labelledby', 'welcome-title');
    dlg.addEventListener('cancel', event => {
      event.preventDefault();
      finish();
    });
    dlg.addEventListener('click', event => {
      const target = /** @type {HTMLElement | null} */ (/** @type {Element | null} */ (event.target)?.closest?.('[data-welcome]'));
      if (!target) return;
      const action = target.dataset.welcome;
      if (action === 'skip' || action === 'done') finish();
      else if (action === 'next') go(1, 'forward');
      else if (action === 'back') go(0, 'back');
      else if (action === 'googleTasks' || action === 'googleKeep') {
        const trigger = target;
        const open = action === 'googleTasks' ? openGoogleTasks : openGoogleKeep;
        open({
          onImported: () => finish(),
          onClosed: () => {
            if (dlg?.open && trigger.isConnected) trigger.focus({ preventScroll: true });
          },
        });
      }
    });
    dlg.addEventListener('change', event => {
      const input = /** @type {HTMLInputElement | null} */ (event.target);
      if (!input || input.tagName !== 'INPUT') return;
      if (input.name === 'welcome-mode') {
        const mode = /** @type {ThemeMode} */ (input.value);
        syncVisibleSchemes(mode);
        selectMode(mode, input.closest('label'), () => {});
      } else if (input.name === 'welcome-light-theme' || input.name === 'welcome-dark-theme') {
        const scheme = /** @type {ColorScheme} */ (input.name === 'welcome-light-theme' ? 'light' : 'dark');
        selectColorTheme(scheme, /** @type {ColorTheme} */ (input.value), input.closest('label'), () => {});
      }
    });
    doc.body.append(dlg);
    return dlg;
  }

  /** @param {ThemeMode} mode */
  function syncVisibleSchemes(mode) {
    if (!dlg) return;
    const inUse = modesInUse(mode);
    for (const section of /** @type {NodeListOf<HTMLElement>} */ (dlg.querySelectorAll('.theme-cards-section[data-scheme]'))) {
      const active = inUse.includes(/** @type {ColorScheme} */ (section.dataset.scheme));
      section.toggleAttribute('data-in-use', active);
      section.hidden = !active;
    }
  }

  /** @param {'forward' | 'back' | 'none'} [direction] */
  function render(direction = 'none') {
    const dialog = ensureDialog();
    const appearance = currentAppearance();
    const inUse = modesInUse(appearance.mode);
    const animClass = direction === 'none' || prefersReducedMotion()
      ? '' : direction === 'forward' ? ' welcome-step-forward' : ' welcome-step-back';

    const source = (/** @type {string} */ action, /** @type {string} */ symbol, /** @type {string} */ name, /** @type {string} */ detail) =>
      `<button type="button" class="theme-card welcome-source" data-welcome="${action}" aria-haspopup="dialog">
        ${icon(symbol)}<span><strong>${name}</strong><small>${detail}</small></span>${icon('chevron-right')}
      </button>`;

    const body = step === 0
      ? `<h2 id="welcome-title" tabindex="-1" autofocus>${t.welcomeTitle}</h2>
        <p class="welcome-lead">${t.welcomeThemeLead}</p>
        <div class="mode-picker" role="radiogroup" aria-label="${t.mode}">
          ${/** @type {ThemeMode[]} */ (Object.keys(modeIcons)).map(mode => `<label class="theme-option mode-option">
            <input type="radio" name="welcome-mode" value="${mode}" class="sr-only"${mode === appearance.mode ? ' checked' : ''}>
            ${icon(modeIcons[mode])}<span>${t.modes[mode]}</span>
          </label>`).join('')}
        </div>
        <div class="themes-section">
          ${/** @type {ColorScheme[]} */ (['light', 'dark']).map(scheme => themeSectionMarkup(scheme, appearance[scheme], inUse.includes(scheme))).join('')}
        </div>`
      : `<h2 id="welcome-title" tabindex="-1" autofocus>${t.welcomeImportTitle}</h2>
        <div class="welcome-sources">
          ${source('googleTasks', 'checkbox', t.welcomeGoogleTasks, t.welcomeGoogleTasksDetail)}
          ${source('googleKeep', 'file', t.welcomeGoogleKeep, t.welcomeGoogleKeepDetail)}
        </div>
        <p class="welcome-lead">${t.welcomeImportLater}</p>`;

    const [quiet, main] = step === 0
      ? [['skip', t.welcomeSkip], ['next', t.welcomeContinue]]
      : [['back', t.back], ['done', t.welcomeStartBoard]];

    dialog.innerHTML = `<div class="welcome-step${animClass}">
      <div class="welcome-copy">
        <div class="welcome-dots" aria-hidden="true">${[0, 1].map(dot => `<span${dot === step ? ' data-current' : ''}></span>`).join('')}</div>
        ${body}
      </div>
      ${step === 0 ? sampleBoardHTML() : ''}
      <div class="welcome-actions">
        <button type="button" class="secondary-button" data-welcome="${quiet[0]}">${quiet[1]}</button>
        <button type="button" class="primary-button is-solid" data-welcome="${main[0]}">${main[1]}</button>
      </div>
    </div>`;

    /** @type {HTMLElement | null} */ (dialog.querySelector('#welcome-title'))?.focus?.({ preventScroll: true });
  }

  /** @param {number} next @param {'forward' | 'back'} direction */
  function go(next, direction) {
    step = next;
    render(direction);
  }

  function finish() {
    handled = true;
    const id = owner();
    if (id) markWelcomeSeen(id);
    if (dlg?.open) dlg.close();
    onClose();
  }

  function maybeOpen() {
    if (handled || dlg?.open) return;
    if (!canShow()) return;
    const id = owner();
    if (!welcomeDue({ state: state(), owner: id })) return;
    step = 0;
    const dialog = ensureDialog();
    render('none');
    dialog.showModal();
  }

  return {
    maybeOpen,
    isOpen: () => Boolean(dlg?.open),
  };
}
