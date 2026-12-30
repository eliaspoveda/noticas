// Images in notes and tasks. An image is a file beside the workspace: the device shrinks it, encrypts it with a key
// made for that image alone, and uploads it. The note or task keeps only a reference, `{ id, key, width, height }`,
// in its `images`. The key travels with the reference inside the encrypted workspace, so whoever can read the item
// can read its images and nobody else can; sharing a list will share its images without encrypting them again.
// This module knows nothing about the DOM or about where a device keeps its own copies.

import { trustedTime } from './trusted-time.js';

/**
 * @typedef {{ id: string, key: string, width: number, height: number }} ImageRef
 *
 * A workspace or a board, or one as a backup writes it, whose lists are `columns`.
 * @typedef {{ lists?: import('./model.js').List[], columns?: import('./model.js').List[] }} CategoryLists
 * @typedef {{ categories: CategoryLists[], trash?: import('./model.js').TrashEntry[] }} ImageHolder
 */

export const MAX_IMAGES_PER_ITEM = 10;
// What a device uploads: a JPEG whose longer side is at most IMAGE_EDGE pixels, of at most MAX_IMAGE_BYTES.
export const IMAGE_EDGE = 1600;
export const MAX_IMAGE_BYTES = 1_000_000;
// The storage rules on the server enforce the same quota for each account.
export const IMAGE_QUOTA_BYTES = 100 * 1024 * 1024;
// However small its files, an account keeps at most this many; the server counts them like the bytes.
export const MAX_IMAGE_FILES = 2000;
// Past this, a device says once that the account's image storage is nearly full.
export const IMAGE_NEARLY_FULL_BYTES = IMAGE_QUOTA_BYTES * 0.9;
export const IMAGE_BUCKET = 'noticas-images';
// A file no note or task refers to is removed once it is this old. Until then a device that has uploaded an image
// has time to upload the workspace that refers to it.
export const UNREFERENCED_IMAGE_MS = 24 * 60 * 60 * 1000;
// What an item with images and no words is called.
export const IMAGE_NAME = 'Image';

const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const keyPattern = /^[\w-]{43}$/;
/** @param {unknown} value */
const size = value => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 20000;

/** @returns {value is ImageRef} @param {import('./model.js').Untrusted} value */
const isImage = value => Boolean(value) && typeof value === 'object' && idPattern.test(value.id) && keyPattern.test(value.key)
  && size(value.width) && size(value.height);

/** Whether a saved `images` field is valid: absent, or a list of distinct images. @param {unknown} value */
export function areImages(value) {
  if (value === undefined) return true;
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_IMAGES_PER_ITEM && value.every(isImage)
    && new Set(value.map(image => image.id)).size === value.length;
}

/**
 * The images given to an action, checked and stripped of anything else. An empty list means none.
 * @param {unknown} value
 * @returns {ImageRef[]}
 */
export function imagesValue(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every(isImage)) throw new Error('Those images could not be added.');
  if (value.length > MAX_IMAGES_PER_ITEM) throw new Error(`A note or task can have up to ${MAX_IMAGES_PER_ITEM} images.`);
  const seen = new Set();
  return value.filter(image => !seen.has(image.id) && seen.add(image.id))
    .map(({ id, key, width, height }) => ({ id, key, width, height }));
}

/** A backup calls a deleted list a column. @param {import('./model.js').TrashEntry} entry @returns {entry is import('./model.js').DeletedList} */
const isListEntry = entry => entry.kind === 'list' || /** @type {string} */ (entry.kind) === 'column';

/** @param {ImageHolder} workspace */
function* itemsOf(workspace) {
  /** @param {CategoryLists} category */
  const lists = function* (category) { for (const list of category.lists ?? category.columns ?? []) yield* list.tasks; };
  for (const category of workspace.categories) yield* lists(category);
  for (const entry of workspace.trash ?? []) {
    if (entry.kind === 'category') yield* lists(entry.entity);
    else if (isListEntry(entry)) yield* entry.entity.tasks;
    else {
      yield entry.entity;
      yield* entry.children ?? [];
    }
  }
}

/**
 * Every image the workspace refers to, in its lists and in its trash, by ID. @returns {Map<string, ImageRef>}
 * @param {ImageHolder} workspace
 */
export function workspaceImages(workspace) {
  const images = new Map();
  for (const item of itemsOf(workspace)) for (const image of item.images ?? []) images.set(image.id, image);
  return images;
}

/**
 * Every image a board refers to, by ID, with the folders its file belongs in: '' for the account's own folder, and
 * a shared list's ID for an image in that list or in its trash. An item that is on both sides for a moment, while
 * it moves, has its image in both.
 * @param {ImageHolder} board
 * @returns {Map<string, { image: ImageRef, folders: string[] }>}
 */
export function boardImages(board) {
  const images = new Map();
  /** @param {import('./model.js').Item} item @param {string} folder */
  const add = (item, folder) => {
    for (const image of item.images ?? []) {
      const known = images.get(image.id);
      if (!known) images.set(image.id, { image, folders: [folder] });
      else if (!known.folders.includes(folder)) known.folders.push(folder);
    }
  };
  /** @param {CategoryLists} category */
  const lists = category => category.lists ?? category.columns ?? [];
  for (const category of board.categories) for (const list of lists(category)) for (const item of list.tasks) add(item, list.sharedId ?? '');
  for (const entry of board.trash ?? []) {
    if (entry.kind === 'category') for (const list of lists(entry.entity)) for (const item of list.tasks) add(item, '');
    else if (isListEntry(entry)) for (const item of entry.entity.tasks) add(item, '');
    else for (const item of [entry.entity, ...entry.children ?? []]) add(item, entry.shared ?? '');
  }
  return images;
}

/** @param {ImageHolder} workspace */
export function hasImages(workspace) {
  for (const item of itemsOf(workspace)) if (item.images?.length) return true;
  return false;
}

const encoder = new TextEncoder();
/** @param {Uint8Array} bytes */
const toBase64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
/** @param {string} value */
const fromBase64url = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0));
// The image's ID is authenticated with it, so one file can't be passed off as another.
/** @param {BufferSource} iv @param {string} id */
const parameters = (iv, id) => ({ name: 'AES-GCM', iv, additionalData: encoder.encode(`noticas.image.v1:${id}`) });
/** @param {string} key @param {KeyUsage} usage */
const importKey = (key, usage) => crypto.subtle.importKey('raw', fromBase64url(key), 'AES-GCM', false, [usage]);

/** A reference for a new image, with a fresh ID and key. @returns {ImageRef} @param {number} width @param {number} height */
export function newImage(width, height) {
  return { id: crypto.randomUUID(), key: toBase64url(crypto.getRandomValues(new Uint8Array(32))), width, height };
}

/** The file to upload: a 12-byte IV followed by the AES-GCM ciphertext. @param {ImageRef} image @param {BufferSource} bytes */
export async function encryptImage(image, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(parameters(iv, image.id), await importKey(image.key, 'encrypt'), bytes);
  const file = new Uint8Array(12 + ciphertext.byteLength);
  file.set(iv);
  file.set(new Uint8Array(ciphertext), 12);
  return file;
}

/** @param {ImageRef} image @param {Uint8Array<ArrayBuffer>} file */
export async function decryptImage(image, file) {
  if (file.byteLength <= 28) throw new Error('Unrecognized encrypted image.');
  const plaintext = await crypto.subtle.decrypt(parameters(file.subarray(0, 12), image.id), await importKey(image.key, 'decrypt'), file.subarray(12));
  return new Uint8Array(plaintext);
}

export class ImageQuotaError extends Error {
  /** @param {boolean} [shared] whether it is the storage of a shared list's owner that is full */
  constructor(shared = false) {
    super('Image storage is full.');
    this.shared = shared;
  }
}

const pathPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/**
 * The image files of one folder on the server: an account's own, or, with `folder`, a shared list's, which is
 * named for the list. `client` is the signed-in Supabase client.
 * @param {{ client: import('./supabase.js').SupabaseClient, owner: string, folder?: string }} options
 */
export function createImageFiles({ client, owner, folder = owner }) {
  const bucket = () => client.storage.from(IMAGE_BUCKET);
  /** @param {string} id */
  const path = id => `${folder}/${id}`;
  const shared = folder !== owner;

  /** The bytes of images the account keeps on the server. */
  async function usage() {
    const { data, error } = await client.rpc('noticas_image_bytes');
    if (error) throw error;
    return Number(data) || 0;
  }

  /** The number of image files the account keeps on the server. */
  async function fileCount() {
    const { data, error } = await client.rpc('noticas_image_files');
    if (error) throw error;
    return Number(data) || 0;
  }

  return {
    usage,
    /**
     * Uploads an encrypted file. A file already there is left as it is: an image never changes.
     * @param {string} id
     * @param {Uint8Array<ArrayBuffer> | Blob} file
     */
    async upload(id, file) {
      const { error } = await bucket().upload(path(id), new Blob([file], { type: 'application/octet-stream' }),
        { contentType: 'application/octet-stream', cacheControl: '31536000', upsert: false });
      if (!error) return;
      const status = Number(error.statusCode ?? error.status);
      if (status === 409 || /exists/i.test(error.message ?? '')) return;
      // The storage rules refuse a new file both when the quota is reached and when the session is not the owner's.
      if (status === 403 || /row-level security/i.test(error.message ?? '')) {
        // A shared list's folder takes an editor's files until its owner's storage is full, which only the owner
        // can measure.
        if (shared) throw new ImageQuotaError(true);
        /** @type {number | null} */
        let used = null;
        try { used = await usage(); } catch { /* Report the refusal as it came. */ }
        const size = 'byteLength' in file ? file.byteLength : file.size;
        if (used !== null && (used >= IMAGE_QUOTA_BYTES || used + size > IMAGE_QUOTA_BYTES)) throw new ImageQuotaError();
        if (used !== null && await fileCount().catch(() => 0) >= MAX_IMAGE_FILES) throw new ImageQuotaError();
      }
      throw error;
    },
    /** The encrypted file, or null when the server has none by that ID. @param {string} id */
    async download(id) {
      const { data, error } = await bucket().download(path(id));
      if (error) {
        const status = Number(/** @type {{ originalError?: { status?: number } }} */ (error).originalError?.status ?? error.statusCode ?? error.status);
        if (status === 404 || status === 400 || /not found/i.test(error.message ?? '')) return null;
        throw error;
      }
      return new Uint8Array(/** @type {ArrayBuffer} */ (await data.arrayBuffer()));
    },
    /** Every file in the folder: its image ID and when it was uploaded. */
    async list() {
      const files = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await bucket().list(folder, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } });
        if (error) throw error;
        for (const file of data) {
          if (pathPattern.test(file.name)) files.push({ id: file.name, uploaded: Date.parse(file.created_at ?? '') || Date.now() });
        }
        if (data.length < 1000) return files;
      }
    },
    /** @param {string[]} ids */
    async remove(ids) {
      for (let start = 0; start < ids.length; start += 100) {
        const { error } = await bucket().remove(ids.slice(start, start + 100).map(path));
        if (error) throw error;
      }
    },
  };
}

/**
 * The files to remove from the server and the images to upload again, given what the server keeps and what the
 * workspace refers to. A file nothing refers to goes once it is old enough; an image the workspace refers to and the
 * server lacks is one a device that still has it uploads again.
 * @param {{ id: string, uploaded: number }[]} files
 * @param {Map<string, ImageRef>} referenced
 */
export function sortImageFiles(files, referenced, now = Date.now()) {
  const present = new Set(files.map(file => file.id));
  const cutoff = trustedTime(now) - UNREFERENCED_IMAGE_MS;
  return {
    remove: files.filter(file => !referenced.has(file.id) && file.uploaded <= cutoff).map(file => file.id),
    missing: [...referenced.keys()].filter(id => !present.has(id)),
  };
}
