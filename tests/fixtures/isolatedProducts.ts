/**
 * Legacy prototype descriptions reused strictly as test-only data.
 *
 * The actual 39 demo IDs are permanently retired by the production catalogue.
 * Giving the test records distinct IDs lets checkout/stock/payment tests exercise
 * real validation without making removed listings purchasable again.
 *
 * IMPORTANT: This file belongs to tests/fixtures only, never a runtime import.
 */
import type { Product } from '../../src/types/store';
import { PRODUCTS as LEGACY_PRODUCTS } from './legacyProducts';
import { runtimeState } from '../../worker/lib/state';

export const PRODUCTS: Product[] = LEGACY_PRODUCTS.map((product) => ({
  ...product,
  id: `test-${product.id}`,
  slug: `test-${product.slug}`,
}));

/** Seed isolated in-memory catalogue only; never affects Supabase or production. */
export function seedTestProducts(): void {
  const existing = new Set(runtimeState.products.map((product) => String(product.id)));
  for (const product of PRODUCTS) {
    if (!existing.has(product.id)) {
      runtimeState.products.push({
        ...product,
        variants: product.variants.map((variant) => ({ ...variant })),
      });
    }
  }
}
