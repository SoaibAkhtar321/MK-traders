import type { ProductGalleryImage } from '../types/store';

export const MAX_PRODUCT_IMAGES = 3;
export const MAX_IMAGE_FILE_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_IMAGE_DIMENSION_PX = 1600;

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
] as const;

export const ALLOWED_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;

export const IMAGE_SLOT_LABELS = [
  'Main Product Image',
  'Additional Image 2',
  'Additional Image 3',
] as const;

export const MAX_IMAGES_HELPER_TEXT = 'You can upload up to 3 images per product.';

export function isSafeHttpOrRelativeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function validateProductImageFile(file: {
  name: string;
  type: string;
  size: number;
}): { ok: true } | { ok: false; error: string } {
  const normalizedType = (file.type || '').toLowerCase().trim();
  const lowerName = (file.name || '').toLowerCase().trim();
  const hasAllowedExtension = ALLOWED_IMAGE_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  const hasAllowedMime = (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(normalizedType);

  if (!hasAllowedMime && !hasAllowedExtension) {
    return {
      ok: false,
      error: 'Please upload a JPG, JPEG, PNG, or WebP image file.',
    };
  }

  if (normalizedType && !hasAllowedMime) {
    return {
      ok: false,
      error: 'Unsupported image format. Please choose a JPG, JPEG, PNG, or WebP image.',
    };
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      error: 'The selected image file is empty. Please choose another photo.',
    };
  }

  if (file.size > MAX_IMAGE_FILE_SIZE_BYTES) {
    return {
      ok: false,
      error: 'This image is larger than 8 MB. Please choose a smaller photo.',
    };
  }

  return { ok: true };
}

/**
 * Resizes and compresses large photos client-side before uploading to object storage
 * (produces an optimized File, never a base64 fallback).
 * If canvas APIs are unavailable or the image is already small, returns the original File.
 */
export async function optimizeImageFileForUpload(file: File): Promise<File> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return file;
  }

  const shouldSkipSmallFile = file.size <= 350 * 1024;

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image could not be decoded.'));
        el.src = objectUrl;
      });

      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (!width || !height) return file;

      const needsResize = width > MAX_IMAGE_DIMENSION_PX || height > MAX_IMAGE_DIMENSION_PX;
      if (shouldSkipSmallFile && !needsResize) {
        return file;
      }

      const scale = needsResize ? Math.min(MAX_IMAGE_DIMENSION_PX / width, MAX_IMAGE_DIMENSION_PX / height) : 1;
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

      const outputMime =
        file.type === 'image/png' ? 'image/webp' : file.type === 'image/webp' ? 'image/webp' : 'image/jpeg';

      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((b) => resolve(b), outputMime, 0.84);
      });

      if (!blob || blob.size === 0) return file;
      if (!needsResize && blob.size >= file.size) return file;

      const ext = outputMime === 'image/webp' ? '.webp' : '.jpg';
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'product-photo';
      return new File([blob], `${baseName}${ext}`, {
        type: outputMime,
        lastModified: Date.now(),
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return file;
  }
}

/**
 * Converts up to 3 visual slots into a normalized ProductGalleryImage[] list
 * where the first valid image is always the primary product image.
 */
export function normalizeSlotsToGalleryImages(
  slots: Array<ProductGalleryImage | null>,
  productName: string,
): ProductGalleryImage[] {
  const valid = slots
    .slice(0, MAX_PRODUCT_IMAGES)
    .filter((item): item is ProductGalleryImage => Boolean(item && item.src && item.src.trim()));

  return valid.map((img, idx) => ({
    ...img,
    src: img.src.trim(),
    alt: (img.alt || productName || 'Product image').trim(),
    caption: (img.caption || IMAGE_SLOT_LABELS[idx] || 'Product photo').trim(),
    sortOrder: idx,
    isPrimary: idx === 0,
  }));
}

/**
 * Loads an existing product's images into the 3 fixed visual slots,
 * placing the primary image in Slot 1 ("Main Product Image").
 */
export function productImagesToSlots(
  images: ProductGalleryImage[] | undefined,
): [ProductGalleryImage | null, ProductGalleryImage | null, ProductGalleryImage | null] {
  const list = Array.isArray(images) ? images.filter((img) => Boolean(img?.src?.trim())) : [];
  if (list.length === 0) return [null, null, null];

  const primaryIdx = list.findIndex((img) => Boolean(img.isPrimary));
  const ordered =
    primaryIdx > 0
      ? [list[primaryIdx], ...list.filter((_, idx) => idx !== primaryIdx)]
      : [...list];

  return [ordered[0] || null, ordered[1] || null, ordered[2] || null];
}
