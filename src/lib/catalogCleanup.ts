import type { Product } from '../types/store';
import { isRemovedSampleProduct } from '../data/removedSampleProducts';

/** Strip retired listings from saved browser catalogue; leave all unrelated storage untouched. */
export function sanitizeSavedProductCatalog(value: unknown): Product[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((p): p is Product =>
    Boolean(p) && typeof p === 'object' && typeof p.id === 'string' &&
    typeof p.slug === 'string' && !isRemovedSampleProduct(p)
  ).map((p) => ({
    ...p,
    status: p.status || 'published',
    enableBuyNow: p.enableBuyNow ?? true,
    enableBulkEnquiry: p.enableBulkEnquiry ?? true,
    images: Array.isArray(p.images) ? p.images : [],
    variants: Array.isArray(p.variants) ? p.variants : [],
  }));
}
