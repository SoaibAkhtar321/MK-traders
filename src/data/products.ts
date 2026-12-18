import { CategorySlug, Product, ProductVariant, VolumeDiscountTier } from '../types/store';

export function getApplicableVolumeDiscount(
  _tiers: VolumeDiscountTier[] | undefined,
  _quantity: number
): number {
  return 0;
}

export function getEffectiveUnitPriceINR(variant: ProductVariant, quantity: number): {
  unitPriceINR: number;
  discountPercent: number;
  lineTotalINR: number;
} {
  const unitPriceINR = variant.priceINR;
  return {
    unitPriceINR,
    discountPercent: 0,
    lineTotalINR: unitPriceINR * quantity,
  };
}

/** Empty runtime catalogue: genuine products come from Supabase and admin. */
export const PRODUCTS: Product[] = [];

const ALL_CATEGORY_ORDER: CategorySlug[] = [
  'rice',
  'honey',
  'spices-masala',
  'clothing',
  'copper-brass',
  'gate-hardware',
];

export function getProductBySlug(slug: string, sourceList: Product[] = PRODUCTS): Product | undefined {
  return sourceList.find((p) => p.slug === slug);
}

export function getProductsByCategory(
  categorySlug: string,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const normalized = categorySlug === 'brass-utensils' ? 'copper-brass' : categorySlug;
  return sourceList.filter((p) => p.category === normalized);
}

/**
 * Dynamically builds a category-balanced featured selection across ALL 6 categories
 * without allowing any single category to dominate.
 */
export function getBalancedFeaturedProducts(
  perCategory = 2,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const buckets = ALL_CATEGORY_ORDER.map((slug) => {
    const items = sourceList.filter((p) => p.category === slug);
    const prioritized = [
      ...items.filter((p) => p.bestseller),
      ...items.filter((p) => !p.bestseller),
    ];
    return prioritized.slice(0, perCategory);
  });

  const balanced: Product[] = [];
  for (let row = 0; row < perCategory; row++) {
    for (const bucket of buckets) {
      if (bucket[row]) balanced.push(bucket[row]);
    }
  }
  return balanced;
}

/**
 * Returns newly added items interleaved across all 6 marketplace categories.
 */
export function getNewArrivalProducts(
  limit = 10,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const buckets = ALL_CATEGORY_ORDER.map((slug) =>
    sourceList.filter((p) => p.category === slug && p.isNewArrival),
  );
  const interleaved: Product[] = [];
  for (let row = 0; row < 4; row++) {
    for (const bucket of buckets) {
      if (bucket[row]) interleaved.push(bucket[row]);
    }
  }
  return interleaved.slice(0, limit);
}

/**
 * Returns popular / bestselling items interleaved evenly across all 6 marketplace categories.
 */
export function getPopularProducts(
  limit = 10,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const buckets = ALL_CATEGORY_ORDER.map((slug) =>
    sourceList.filter((p) => p.category === slug && (p.isPopular || p.bestseller)),
  );
  const interleaved: Product[] = [];
  for (let row = 0; row < 4; row++) {
    for (const bucket of buckets) {
      if (bucket[row]) interleaved.push(bucket[row]);
    }
  }
  return interleaved.slice(0, limit);
}

export function getRelatedProducts(
  product: Product,
  limit = 4,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const sameCategory = sourceList.filter(
    (p) => p.category === product.category && p.id !== product.id,
  );
  const others = sourceList.filter(
    (p) => p.category !== product.category && p.bestseller,
  );
  return [...sameCategory, ...others].slice(0, limit);
}
