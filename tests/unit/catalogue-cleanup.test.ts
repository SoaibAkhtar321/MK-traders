import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '../../src/data/categories';
import {
  PRODUCTS, getBalancedFeaturedProducts, getNewArrivalProducts, getPopularProducts,
  getProductBySlug, getProductsByCategory, getRelatedProducts,
} from '../../src/data/products';
import { EXPANDED_MARKETPLACE_PRODUCTS } from '../../src/data/marketplaceProducts';
import { REMOVED_SAMPLE_PRODUCT_IDS, REMOVED_SAMPLE_PRODUCT_SLUGS, isRemovedSampleProduct } from '../../src/data/removedSampleProducts';
import { sanitizeSavedProductCatalog } from '../../src/lib/catalogCleanup';
import type { Product } from '../../src/types/store';
const real = {
  id: 'real-admin-product', slug: 'premium-basmati-rice-1121', name: 'Verified Real Product',
  status: 'published', images: [], variants: [], category: 'rice', bestseller: false,
} as unknown as Product;

describe('catalogue seed retirement', () => {
  it('ships an empty seed and retains the six independent categories', () => {
    expect(PRODUCTS).toEqual([]);
    expect(EXPANDED_MARKETPLACE_PRODUCTS).toEqual([]);
    expect(CATEGORIES).toHaveLength(6);
    expect(CATEGORIES.every((c) => Boolean(c.heroImage))).toBe(true);
  });
  it('recognizes all 39 retired identities, without rejecting new real IDs', () => {
    expect(REMOVED_SAMPLE_PRODUCT_IDS.size).toBe(39);
    expect(REMOVED_SAMPLE_PRODUCT_SLUGS.size).toBe(39);
    expect(isRemovedSampleProduct({ id: 'prod-rice-1121' })).toBe(true);
    expect(isRemovedSampleProduct({ slug: 'premium-basmati-rice-1121' })).toBe(true);
    expect(isRemovedSampleProduct(real)).toBe(false);
  });
  it('removes stale entries but keeps genuine products and accepts empty catalogues', () => {
    const retired = { ...real, id: 'prod-rice-1121' };
    expect(sanitizeSavedProductCatalog([retired, real])).toEqual([expect.objectContaining({ id: real.id, images: [] })]);
    expect(sanitizeSavedProductCatalog([retired])).toEqual([]);
    expect(sanitizeSavedProductCatalog([])).toEqual([]);
    expect(sanitizeSavedProductCatalog('invalid')).toBeNull();
  });
  it('does not break catalogue helpers when no products are published', () => {
    expect(getProductBySlug('unknown')).toBeUndefined();
    expect(getProductsByCategory('rice')).toEqual([]);
    expect(getBalancedFeaturedProducts()).toEqual([]);
    expect(getNewArrivalProducts()).toEqual([]);
    expect(getPopularProducts()).toEqual([]);
    expect(getRelatedProducts(real)).toEqual([]);
    expect(getProductBySlug(real.slug, [real])).toBe(real);
  });
});
