import { newQrSignInOffer, QR_SIGN_IN_LIFETIME_MS } from './core.js';

// An offer lasts a minute past its code, for a scan made just before the code changed.
const GRACE_MS = 60 * 1000;
// The codes this device is showing, and the account that offered them. The server keeps each offer for three minutes
// whether or not a screen still shows it, and lets an account have five sign-ins going at once, so a screen that is
// opened again shows the code it already has instead of offering another. Kept only while the page lives.
let kept = { owner: null, offers: [] };

/**
 * The offers a signed-in device shows now, newest first: the one whose code is on screen and, for a minute, the one
 * before it. Offers a new one to the server only when there is none or the newest's code has run out; `made` says
 * whether it did. Throws when the new one could not be offered, and then shows none.
 * @param {{ id: string, offerQrSignIn: (id: string) => Promise<void> }} account
 * @returns {Promise<{ offers: (import('./core.js').ShownQrSignIn & { expires: number })[], made: boolean }>}
 */
export async function shownQrOffers(account, { now = Date.now(), make = newQrSignInOffer } = {}) {
  let offers = kept.owner === account.id ? kept.offers.filter(offer => offer.expires + GRACE_MS > now) : [];
  let made = false;
  if (!offers.length || now >= offers[0].expires) {
    const offer = { ...await make(), expires: now + QR_SIGN_IN_LIFETIME_MS };
    await account.offerQrSignIn(offer.id);
    offers = [offer, ...offers].slice(0, 2);
    made = true;
  }
  kept = { owner: account.id, offers };
  return { offers, made };
}

/** An offer takes one key, so once anything came for a code, none of the codes on screen is shown again. */
export function spendQrOffers() {
  kept = { owner: null, offers: [] };
}
