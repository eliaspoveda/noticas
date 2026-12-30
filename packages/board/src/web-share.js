const pending = new Set();

// The service worker stores the content locally and only puts its ID in the URL.
/** @param {(text: string, finishShare: () => void) => void} review @param {() => void} unavailable */
export async function receiveWebShare(review, unavailable) {
  const hash = location.hash;
  const id = /^#share=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(hash)?.[1];
  if (!id || pending.has(id)) return;
  pending.add(id);

  try {
    // A duplicated tab must not offer the same share while it is being reviewed.
    await navigator.locks.request(`noticas-share-${id}`, async () => {
      const cache = await caches.open('noticas-shares');
      const key = new URL(`share-target/${id}`, document.baseURI);
      const response = await cache.match(key);
      if (response && Date.parse(response.headers.get('Expires') ?? '') > Date.now()) {
        const text = await response.text();
        await new Promise(resolve => review(text, () => resolve(undefined)));
      } else unavailable();
      await cache.delete(key);
    });
  } catch {
    unavailable();
  } finally {
    pending.delete(id);
    if (location.hash === hash) {
      const url = new URL(location.href);
      url.hash = '';
      history.replaceState(history.state, '', url);
    }
  }
}
