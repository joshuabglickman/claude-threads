import type { ImageAttachment } from './model';

/** Types Claude accepts as-is; anything else (e.g. BMP) is converted to PNG. */
const ACCEPTED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** Longest edge Claude uses without downscaling itself; bigger images only cost time and tokens. */
const MAX_EDGE = 1568;
/** Stay well under the API's 5 MB per-image limit. */
const MAX_BYTES = 3.5 * 1024 * 1024;
const THUMB_EDGE = 160;

/**
 * Turns a pasted or dropped image into an attachment: scaled down to what Claude uses, plus a small thumbnail.
 * Rejects if the browser can't decode it.
 */
export async function prepareImage(blob: Blob, name: string): Promise<ImageAttachment> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await load(url);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) throw new Error('empty image');
    const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
    let mediaType = blob.type;
    let data: string;
    if (scale === 1 && ACCEPTED.has(blob.type) && blob.size <= MAX_BYTES) {
      data = await base64(blob);
    } else {
      const canvas = draw(img, Math.round(w * scale), Math.round(h * scale));
      mediaType = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      data = dataPart(canvas.toDataURL(mediaType, 0.9));
      if (data.length * 0.75 > MAX_BYTES) {
        mediaType = 'image/jpeg';
        data = dataPart(canvas.toDataURL(mediaType, 0.85));
      }
    }
    const t = Math.min(1, THUMB_EDGE / Math.max(w, h));
    const thumb = draw(img, Math.max(1, Math.round(w * t)), Math.max(1, Math.round(h * t))).toDataURL('image/webp', 0.8);
    return { name, mediaType, data, thumb };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A base64 file from the host as a Blob, for prepareImage. */
export function base64ToBlob(data: string, mediaType: string): Blob {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mediaType });
}

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('not an image the browser can read'));
    img.src = url;
  });
}

function draw(img: HTMLImageElement, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

function dataPart(dataUrl: string): string {
  return dataUrl.substring(dataUrl.indexOf(',') + 1);
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(dataPart(r.result as string));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
