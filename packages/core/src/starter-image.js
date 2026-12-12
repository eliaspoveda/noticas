// The picture in a new workspace's notes. Its file, starter-daisies.jpg beside this module, ships with the apps and
// the command line, and every device serves its own bundled copy directly: it is never uploaded to or downloaded from
// the server, so it uses no storage quota, leaks no server-side metadata, and cannot be substituted on the server.
//
// Its reference is worked out like the starter workspace's IDs: the ID from the account's ID, so every device of the
// account refers to the same image, and the key from the ID, so any device can tell the picture from the others, the
// devices of the people a list with it is shared with included. Every other picture gets a random key. A workspace
// kept on one device only uses the reference worked out for 'local'.
import { seededUuid, seededWords } from './seeded.js';

export const STARTER_IMAGE_FILE = 'starter-daisies.jpg';
export const STARTER_IMAGE_SIZE = Object.freeze({ width: 600, height: 901 });

/** @param {string} id */
function keyFor(id) {
  const word = seededWords(`noticas.starter-image.key.v1:${id}`);
  const hex = Array.from({ length: 8 }, word).join('');
  const bytes = Array.from({ length: 32 }, (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** The starter picture's reference for an account. @param {string} [owner] @returns {import('./images.js').ImageRef} */
export function starterImage(owner) {
  const id = seededUuid(seededWords(`noticas.starter-image.v1:${typeof owner === 'string' && owner ? owner : 'local'}`));
  return { id, key: keyFor(id), ...STARTER_IMAGE_SIZE };
}

/** Whether a reference is the starter picture's, whichever account it was made for. @param {import('./images.js').ImageRef} image */
export const isStarterImage = image => image.width === STARTER_IMAGE_SIZE.width && image.height === STARTER_IMAGE_SIZE.height
  && image.key === keyFor(image.id);
