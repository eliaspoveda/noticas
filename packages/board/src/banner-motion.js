// Every banner on the board moves the same way: it slides in once when it comes on screen, stays still while it is
// there, and slides back out where it came from once it is dealt with. The board redraws its banners with every render,
// so a banner is told apart by what it is, not by its element, and a redraw showing the same one again leaves it
// still. Banners share a place on the board, one at a time: the first not hidden in a place is the one on screen.

const ENTERING = 'banner-entering';
const LEAVING = 'banner-leaving';
const PULSING = 'banner-pulsing';

/**
 * What a banner says, as far as sliding it in again goes: which banner, the sync state it shows, and a stale tab.
 * @param {HTMLElement} banner
 */
function bannerKey(banner) {
  return `${banner.id}:${banner.dataset?.mode ?? ''}:${banner.classList.contains('can-reload')}`;
}

/**
 * @typedef {{ banners: () => ArrayLike<Element | null> | null | undefined }} Place
 * @param {{
 *   places: Place[],
 *   schedule?: (run: () => void) => void,
 *   enter?: (banner: HTMLElement) => void,
 *   leave?: (banner: HTMLElement, live: HTMLElement) => void,
 * }} options
 * `enter` runs when a banner comes on screen or changes what it says.
 * `leave` shows a banner that has gone sliding out, given the banner as it was last on screen and the element now
 * drawn for it, hidden. It isn't called when the banner went with the board itself.
 */
export function createBannerMotion({ places, schedule = queueMicrotask, enter = () => {}, leave = () => {} }) {
  /** @type {Array<{ key: string | null, banner: HTMLElement | null }>} */
  const shown = places.map(() => ({ key: null, banner: null }));
  let pending = false;

  function update() {
    pending = false;
    places.forEach((place, index) => {
      const banners = /** @type {HTMLElement[]} */ (Array.from(place.banners() ?? []).filter(Boolean));
      const banner = banners.find(element => !element.hidden) ?? null;
      const key = banner ? bannerKey(banner) : null;
      const last = shown[index];
      if (key === last.key) {
        last.banner = banner;
        return;
      }
      // A banner that changed what it says slides in again in place; one that went slides out.
      const prevBanner = last.banner;
      if (prevBanner && prevBanner.id !== banner?.id) {
        const live = banners.find(element => element.id === prevBanner.id);
        if (live?.hidden) leave(prevBanner, live);
      }
      shown[index] = { key, banner };
      if (!banner) return;
      banner.classList.add(ENTERING);
      /** @param {AnimationEvent} event */
      const finishEnter = event => {
        if (event?.animationName && event.animationName !== 'banner-enter') return;
        banner.classList.remove(ENTERING);
        banner.removeEventListener?.('animationend', finishEnter);
      };
      banner.addEventListener('animationend', finishEnter);
      enter(banner);
    });
  }

  // Banners change in several steps within one update, so the ones on screen are read once they are all done.
  return function bannersChanged() {
    if (pending) return;
    pending = true;
    schedule(update);
  };
}

/**
 * Slides out a copy of a banner that has gone, where it last stood, over whatever comes next. The copy keeps the
 * banner's id so it keeps its look; it sits outside the board, so the board's own lookups never find it.
 * @param {HTMLElement} banner the banner as it was last on screen
 * @param {HTMLElement} live the element drawn for it now, hidden
 * @param {Element} anchor the copy is placed right after it
 */
export function slideOut(banner, live, anchor) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Measured where it stands now, not where it stood, as the board may have moved under it since.
  const wasHidden = live.hidden;
  live.hidden = false;
  const bounds = live.getBoundingClientRect();
  live.hidden = wasHidden;
  if (!bounds.width || !bounds.height) return;
  const copy = /** @type {HTMLElement} */ (banner.cloneNode(true));
  copy.hidden = false;
  copy.classList.remove(ENTERING, PULSING);
  copy.classList.add(LEAVING);
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  Object.assign(copy.style, {
    position: 'fixed', left: `${bounds.left}px`, top: `${bounds.top}px`, right: 'auto', bottom: 'auto',
    width: `${bounds.width}px`, height: `${bounds.height}px`, margin: '0', maxWidth: 'none', maxInlineSize: 'none',
    boxSizing: 'border-box',
  });
  anchor.after(copy);
  const remove = () => copy.remove();
  copy.addEventListener('animationend', remove, { once: true });
  copy.addEventListener('animationcancel', remove, { once: true });
  // In case the animation never runs, the copy still goes.
  setTimeout(remove, 1000);
}

/**
 * Pulses a banner once to draw the eye when it arrives, in step with its sound effect.
 * @param {HTMLElement} banner
 */
export function pulseBanner(banner) {
  banner.classList.add(PULSING);
  /** @param {AnimationEvent} event */
  const finish = event => {
    if (event?.animationName && !event.animationName.startsWith('share-invite-pulse')) return;
    banner.classList.remove(PULSING);
    banner.removeEventListener?.('animationend', finish);
    banner.removeEventListener?.('animationcancel', finish);
  };
  banner.addEventListener('animationend', finish);
  banner.addEventListener('animationcancel', finish);
}
