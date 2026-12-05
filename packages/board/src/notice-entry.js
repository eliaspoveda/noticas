// Slides in the board notice on screen when it is a different one from the last. The board redraws its notices with
// every render, so the notice is told apart by what it is, not by its element, and a redraw showing the same notice
// again doesn't replay the slide.

const ENTERING = 'notice-entering';

/** What a notice says, as far as sliding it in again goes: which notice, the sync state it shows, and a stale tab. */
function noticeKey(notice) {
  return `${notice.id}:${notice.dataset?.mode ?? ''}:${notice.classList.contains('can-reload')}`;
}

/** @param {{ container: () => { children: ArrayLike<any> } | null, schedule?: (run: () => void) => void }} options */
export function createNoticeEntry({ container, schedule = queueMicrotask }) {
  let shown = null, pending = false;

  function update() {
    pending = false;
    // The first notice not hidden is the one on screen; the styles hide any after it.
    const notice = Array.from(container()?.children ?? []).find(element => !element.hidden) ?? null;
    const key = notice ? noticeKey(notice) : null;
    if (key === shown) return;
    shown = key;
    if (!notice) return;
    notice.classList.add(ENTERING);
    notice.addEventListener('animationend', () => notice.classList.remove(ENTERING), { once: true });
  }

  // Notices change in several steps within one update, so the one on screen is read once they are all done.
  return function noticesChanged() {
    if (pending) return;
    pending = true;
    schedule(update);
  };
}
