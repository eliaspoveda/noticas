// Recovery content is fixed here so it never renders input or exception text.
const reloadAction = { href: '', label: 'Reload Noticas' };
const shareAction = { href: './', label: 'Open Noticas' };
/** @type {Record<'startup' | 'workspace' | 'emptyShare' | 'failedShare', { title: string, description?: string, action?: { href: string, label: string } }>} */
const messages = {
  startup: { title: 'Noticas couldn’t start' },
  workspace: { title: 'Noticas couldn’t open your workspace' },
  emptyShare: {
    title: 'There’s nothing to share',
    description: 'Share some text or a link to add a task to Noticas.',
    action: shareAction,
  },
  failedShare: {
    title: 'Noticas couldn’t open this share',
    description: 'Try sharing the text or link again.',
    action: shareAction,
  },
};

/** @param {keyof typeof messages} kind */
export function recoveryHTML(kind) {
  const { title, description, action = reloadAction } = messages[kind];
  return `<main id="main" class="app-status" tabindex="-1" aria-labelledby="recovery-title">
    <div class="app-status-content">
      <h1 id="recovery-title">${title}</h1>
      ${description ? `<p>${description}</p>` : ''}
      <a class="primary-button app-status-action" href="${action.href}">${action.label}</a>
    </div>
  </main>`;
}

/** @param {Element} app @param {keyof typeof messages} kind */
export function showRecovery(app, kind) {
  app.innerHTML = recoveryHTML(kind);
  /** @type {HTMLElement | null} */ (app.firstElementChild)?.focus();
}
