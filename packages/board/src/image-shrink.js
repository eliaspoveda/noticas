import { IMAGE_EDGE, MAX_IMAGE_BYTES } from './core.js';

export class UnreadableImageError extends Error {}

/**
 * Shrinks a picture to what Noticas keeps: a JPEG whose longer side is at most IMAGE_EDGE pixels and whose size is
 * at most MAX_IMAGE_BYTES. Transparent areas become white. The original is not kept.
 * @param {Blob} file
 * @returns {Promise<{ bytes: ArrayBuffer, width: number, height: number }>}
 */
export async function shrinkImage(file) {
  let bitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new UnreadableImageError(); }
  try {
    let scale = Math.min(1, IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 6; attempt++, scale *= 0.7) {
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new UnreadableImageError();
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, width, height);
      // Lower the quality before the size: a barcode stays readable at a lower quality, not at a smaller size.
      for (const quality of [0.85, 0.7, 0.5]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= MAX_IMAGE_BYTES) return { bytes: await blob.arrayBuffer(), width, height };
      }
    }
    throw new UnreadableImageError();
  } finally {
    bitmap.close();
  }
}
