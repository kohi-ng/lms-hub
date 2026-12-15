const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const IMAGE_QUALITIES = [0.9, 0.8, 0.7, 0.6];

export function pickImageFiles(dataTransferItems) {
  const files = [];
  for (const item of Array.from(dataTransferItems || [])) {
    const file = item?.getAsFile ? item.getAsFile() : item;
    if (file && ACCEPTED_TYPES.has(String(file.type || '').toLowerCase())) files.push(file);
  }
  return files;
}

export function computeScaledSize(width, height, maxEdge) {
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  const edge = Math.max(1, Number(maxEdge) || 1);
  if (!w || !h) return { width: 0, height: 0 };
  const scale = Math.min(1, edge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Không thể nén ảnh.')), type, quality);
  });
}

export async function compressImage(file, { maxBytes = 7.5 * 1024 * 1024, maxEdge = 3000 } = {}) {
  if (!file || !ACCEPTED_TYPES.has(String(file.type || '').toLowerCase())) {
    throw new TypeError('Chỉ nhận ảnh PNG, JPG hoặc WebP.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const size = computeScaledSize(bitmap.width, bitmap.height, maxEdge);
    const needsResize = size.width !== bitmap.width || size.height !== bitmap.height;
    if (!needsResize && file.size <= maxBytes) return file;

    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);

    for (const type of ['image/webp', 'image/jpeg']) {
      for (const quality of IMAGE_QUALITIES) {
        const blob = await canvasBlob(canvas, type, quality);
        if (blob.type !== type) break;
        if (blob.size <= maxBytes) {
          const extension = type === 'image/webp' ? 'webp' : 'jpg';
          const base = String(file.name || 'image').replace(/\.[^.]+$/, '');
          return new File([blob], `${base}.${extension}`, { type, lastModified: Date.now() });
        }
      }
    }
    throw new Error('Ảnh vẫn vượt quá giới hạn 7,5 MB sau khi nén.');
  } finally {
    bitmap.close?.();
  }
}
