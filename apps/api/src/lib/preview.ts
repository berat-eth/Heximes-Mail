export type PreviewKind = 'png' | 'jpeg' | 'gif' | 'webp' | 'pdf';

export const PREVIEW_MIME: Record<PreviewKind, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

function startsWith(buf: Uint8Array, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) if (buf[offset + i] !== bytes[i]) return false;
  return true;
}

function ascii(buf: Uint8Array, text: string, offset = 0): boolean {
  return startsWith(buf, [...text].map((c) => c.charCodeAt(0)), offset);
}

/** İçerik baytlarından görsel türünü tanır (SVG/HTML asla burada eşleşmez). */
export function sniffRasterImage(buf: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(buf, 'GIF87a') || ascii(buf, 'GIF89a')) return 'image/gif';
  if (ascii(buf, 'RIFF') && ascii(buf, 'WEBP', 8)) return 'image/webp';
  return null;
}

/** Ek önizleme türü: yalnızca raster görseller ve PDF. SVG, HTML, betik asla önizlenmez. */
export function sniffPreview(buf: Uint8Array): PreviewKind | null {
  const raster = sniffRasterImage(buf);
  if (raster === 'image/png') return 'png';
  if (raster === 'image/jpeg') return 'jpeg';
  if (raster === 'image/gif') return 'gif';
  if (raster === 'image/webp') return 'webp';
  if (ascii(buf, '%PDF-')) return 'pdf';
  return null;
}
