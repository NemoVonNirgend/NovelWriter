/** Covers are library artwork on this computer, separate from manuscript text.
 * Decode the chosen file, then keep a small, orientation-correct JPEG copy. */
import { coverImage } from '../domain/bookExport';

export const COVER_SOURCE_LIMIT = 20 * 1024 * 1024;
export const COVER_STORED_LIMIT = 96 * 1024;

export async function prepareLibraryCover(file: File): Promise<number[]> {
  if (!file.size || file.size > COVER_SOURCE_LIMIT) throw new Error('Choose a JPEG or PNG image under 20 MB.');
  const source = coverImage(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That image could not be opened. Choose another JPEG or PNG.'));
    // Sniffed bytes, rather than the filename or the file picker MIME type.
    img.src = url.replace(/^data:[^;]*;/, `data:${source.type};`);
  });
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('Choose an image with fewer than 40 million pixels.');
  const scale = Math.min(1, 320 / image.naturalWidth, 480 / image.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('The image preview could not be prepared.');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [.88, .72, .5]) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob?.type === 'image/jpeg' && blob.size <= COVER_STORED_LIMIT) return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }
  throw new Error('That image could not be made small enough for a library cover.');
}
