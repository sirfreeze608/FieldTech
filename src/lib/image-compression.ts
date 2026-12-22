export const MAX_REPAIR_PHOTOS = 6;
export const MAX_TOTAL_PHOTO_BYTES = 620 * 1024; // ~620 KB raw (~830 KB base64) safe budget inside 1 MB Firestore doc limit

export interface CompressedPhoto {
  id: string;
  dataUrl: string;
  bytes: number;
  name: string;
  width: number;
  height: number;
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.ceil((base64.length * 3) / 4);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Unable to read image "${file.name}".`));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Unsupported image format "${file.name}".`));
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

export async function compressImageFile(
  file: File,
  options: { maxDimension?: number; quality?: number; maxSingleBytes?: number } = {}
): Promise<CompressedPhoto> {
  const maxDimension = options.maxDimension ?? 1280;
  const initialQuality = options.quality ?? 0.72;
  const maxSingleBytes = options.maxSingleBytes ?? 130 * 1024;

  const img = await loadImageFromFile(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;

  const scale = Math.min(1, maxDimension / Math.max(srcWidth, srcHeight));
  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas context unavailable for image compression.');
  }

  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  let quality = initialQuality;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let bytes = estimateDataUrlBytes(dataUrl);

  // Adaptive quality step-down for dense job-site photos
  while (bytes > maxSingleBytes && quality > 0.42) {
    quality = Math.max(0.4, Number((quality - 0.12).toFixed(2)));
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    bytes = estimateDataUrlBytes(dataUrl);
  }

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    dataUrl,
    bytes,
    name: file.name || 'repair-photo.jpg',
    width: targetWidth,
    height: targetHeight,
  };
}
