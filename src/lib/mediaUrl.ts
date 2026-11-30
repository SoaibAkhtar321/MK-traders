const APPROVED_R2_PREFIXES = ['products/', 'categories/', 'banners/', 'uploads/'];

function getConfiguredR2BaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_R2_PUBLIC_BASE_URL ||
    process.env.R2_PUBLIC_BASE_URL ||
    '';
  return raw.trim().replace(/\/+$/, '');
}

/**
 * Resolves a product/category image URL safely across:
 * - Static public assets (`/assets/images/...`, including normalizing legacy `/src/assets/...`)
 * - Direct https:// or data:image/... URLs
 * - Worker media proxy paths (`/api/media/products/...`) upgraded to configured R2 CDN base URL when set
 * - Bare R2 object keys (`products/...`, `categories/...`, `banners/...`, `uploads/...`)
 */
export function resolveMediaUrl(src: string): string {
  const trimmed = (src || '').trim();
  if (!trimmed) return '';

  if (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://')
  ) {
    return trimmed;
  }

  // Gracefully normalize any legacy Vite `/src/assets/...` path stored in localStorage or DB records
  if (trimmed.startsWith('/src/assets/')) {
    return trimmed.slice('/src'.length);
  }

  const r2Base = getConfiguredR2BaseUrl();

  if (trimmed.startsWith('/api/media/')) {
    const objectKey = trimmed.slice('/api/media/'.length).replace(/^\/+/, '');
    return r2Base && objectKey ? `${r2Base}/${objectKey}` : trimmed;
  }

  if (APPROVED_R2_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
    return r2Base ? `${r2Base}/${trimmed}` : `/api/media/${trimmed}`;
  }

  return trimmed;
}

/**
 * Extracts an R2 object key from a Worker proxy URL (/api/media/...) or configured R2 CDN URL.
 * Returns null for bundled local assets or external third-party URLs.
 */
export function extractR2ObjectKey(src: string): string | null {
  const trimmed = (src || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/api/media/')) {
    const key = decodeURIComponent(trimmed.slice('/api/media/'.length));
    return APPROVED_R2_PREFIXES.some((prefix) => key.startsWith(prefix)) ? key : null;
  }

  const r2Base = getConfiguredR2BaseUrl();
  if (r2Base && trimmed.startsWith(`${r2Base}/`)) {
    const key = decodeURIComponent(trimmed.slice(r2Base.length + 1));
    return APPROVED_R2_PREFIXES.some((prefix) => key.startsWith(prefix)) ? key : null;
  }

  if (APPROVED_R2_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
    return trimmed;
  }

  return null;
}
