import sharp from 'sharp';
import AdmZip from 'adm-zip';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|avif|tiff?|gif)$/i;

export function getUploadsDir(): string {
  const dir = process.env.UPLOADS_DIR || path.resolve(process.cwd(), 'data', 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export interface ProcessedPhoto {
  origName: string;
  thumbUrl: string;
  fullUrl: string;
  width: number;
  height: number;
}

export async function processImageBuffer(villaId: number, origName: string, buf: Buffer): Promise<ProcessedPhoto> {
  const baseDir = getUploadsDir();
  const villaDir = path.join(baseDir, 'villas', String(villaId));
  fs.mkdirSync(villaDir, { recursive: true });

  const id = crypto.randomBytes(6).toString('hex');
  const fullName = `${id}-full.webp`;
  const thumbName = `${id}-thumb.webp`;
  const fullPath = path.join(villaDir, fullName);
  const thumbPath = path.join(villaDir, thumbName);

  const fullInfo = await sharp(buf, { failOn: 'none' })
    .rotate() // Auto-orient using EXIF, strips EXIF tags by default
    .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 84, effort: 4 })
    .toFile(fullPath);

  await sharp(buf, { failOn: 'none' })
    .rotate()
    .resize({ width: 720, height: 540, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80, effort: 4 })
    .toFile(thumbPath);

  return {
    origName: path.basename(origName),
    thumbUrl: `/uploads/villas/${villaId}/${thumbName}`,
    fullUrl: `/uploads/villas/${villaId}/${fullName}`,
    width: fullInfo.width,
    height: fullInfo.height,
  };
}

export function extractImagesFromZip(zipBuf: Buffer): Array<{ name: string; data: Buffer }> {
  const zip = new AdmZip(zipBuf);
  const entries = zip.getEntries();
  const images: Array<{ name: string; data: Buffer }> = [];

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const entryName = entry.entryName;
    if (entryName.includes('__MACOSX') || path.basename(entryName).startsWith('.')) continue;
    if (!IMAGE_EXT_RE.test(entryName)) continue;
    const data = entry.getData();
    if (data && data.length > 512) {
      images.push({ name: path.basename(entryName), data });
    }
  }

  // Natural sort so WA0002 comes before WA0010
  images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return images;
}

export function removeUploadedFile(urlPath: string): void {
  if (!urlPath.startsWith('/uploads/')) return;
  const rel = urlPath.slice('/uploads/'.length);
  const full = path.resolve(getUploadsDir(), rel);
  const root = path.resolve(getUploadsDir());
  if (!full.startsWith(root)) return;
  try {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {}
}
