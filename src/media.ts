import sharp from 'sharp';
import AdmZip from 'adm-zip';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|avif|tiff?|gif)$/i;
const VIDEO_EXT_MAP: Record<string, string> = {
  '.mp4': '.mp4',
  '.mov': '.mov',
  '.webm': '.webm',
  '.m4v': '.m4v',
};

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

export function toRelativeUploadsPath(urlOrPath: string): string {
  const trimmed = String(urlOrPath || '').trim();
  if (!trimmed) return '';
  const idx = trimmed.indexOf('/uploads/');
  if (idx !== -1) {
    return trimmed.slice(idx).split(/[?#]/)[0];
  }
  return trimmed;
}

export async function saveVideoStream(
  villaId: number,
  origName: string,
  mimetype: string,
  stream: NodeJS.ReadableStream
): Promise<{ videoUrl: string; origName: string }> {
  const baseDir = getUploadsDir();
  const villaDir = path.join(baseDir, 'villas', String(villaId));
  fs.mkdirSync(villaDir, { recursive: true });

  const rawExt = path.extname(origName || '').toLowerCase();
  let ext = VIDEO_EXT_MAP[rawExt] || '';
  if (!ext) {
    if (mimetype === 'video/quicktime') ext = '.mov';
    else if (mimetype === 'video/webm') ext = '.webm';
    else if (mimetype === 'video/x-m4v') ext = '.m4v';
    else ext = '.mp4';
  }

  const id = crypto.randomBytes(6).toString('hex');
  const fileName = `video-${id}${ext}`;
  const fullPath = path.join(villaDir, fileName);

  try {
    await pipeline(stream, fs.createWriteStream(fullPath));
    const stat = fs.statSync(fullPath);
    if ((stream as any).truncated) {
      throw new Error('Video boyutu maksimum yukleme limitini asti.');
    }
    if (!stat.size) {
      throw new Error('Bos video dosyasi.');
    }
  } catch (err) {
    try {
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    } catch {}
    throw err;
  }

  return {
    videoUrl: `/uploads/villas/${villaId}/${fileName}`,
    origName: path.basename(origName || fileName),
  };
}

export function removeUploadedFile(urlPath: string): void {
  const normalized = toRelativeUploadsPath(urlPath);
  if (!normalized.startsWith('/uploads/')) return;
  const rel = normalized.slice('/uploads/'.length);
  const full = path.resolve(getUploadsDir(), rel);
  const root = path.resolve(getUploadsDir());
  if (!full.startsWith(root)) return;
  try {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {}
}
