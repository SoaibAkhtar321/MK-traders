import { ManagedCategory, Product } from '../types/store';

export const RECENT_SEARCHES_KEY = 'mk_traders_recent_searches_v1';

export const POPULAR_SEARCH_TERMS = [
  '1121 Basmati Rice',
  'Wild Forest Honey',
  'Turmeric',
  'Cotton Kurta',
  'Copper Bottle',
  'Gate Kundi',
  'Brass Thali',
  'L-Angle',
];

function tokenize(input: string): string[] {
  return input
    .toLowerCase()
    .trim()
    .split(/[\s,/+-]+/)
    .filter((t) => t.length > 0);
}

/**
 * Relevance-ranked multi-token marketplace product search across:
 * name, subtitle, category, subcategory, variants (labels/units/SKUs),
 * sizes, colours, specifications, highlights, and description.
 */
export function searchProducts(products: Product[], rawQuery: string): Product[] {
  const normalized = rawQuery.trim().toLowerCase();
  if (!normalized) return products;

  const tokens = tokenize(normalized);
  if (tokens.length === 0) return products;

  const scored: { product: Product; score: number }[] = [];

  for (const product of products) {
    const nameLower = product.name.toLowerCase();
    const catLower = `${product.categoryName} ${product.subcategory || ''}`.toLowerCase();
    const variantText = product.variants
      .map((v) => `${v.label} ${v.sellingUnit} ${v.weightOrSize} ${v.sku}`)
      .join(' ')
      .toLowerCase();
    const optionsText = [
      ...(product.sizes || []),
      ...(product.colors || []).map((c) => c.name),
    ]
      .join(' ')
      .toLowerCase();
    const specsText = product.specifications
      .map((s) => `${s.label} ${s.value}`)
      .join(' ')
      .toLowerCase();
    const fullHaystack = `${nameLower} ${product.shortSubtitle.toLowerCase()} ${catLower} ${product.packagingSummary.toLowerCase()} ${variantText} ${optionsText} ${specsText} ${product.highlights.join(' ').toLowerCase()} ${product.description.toLowerCase()}`;

    const allTokensMatch = tokens.every((token) => fullHaystack.includes(token));
    if (!allTokensMatch) continue;

    let score = 0;
    if (nameLower === normalized) score += 120;
    else if (nameLower.startsWith(normalized)) score += 90;
    else if (nameLower.includes(normalized)) score += 70;

    if (tokens.every((t) => nameLower.includes(t))) score += 50;
    if (tokens.every((t) => catLower.includes(t))) score += 35;
    if (tokens.some((t) => variantText.includes(t))) score += 20;
    if (tokens.some((t) => optionsText.includes(t))) score += 15;
    if (tokens.some((t) => specsText.includes(t))) score += 12;
    if (product.bestseller) score += 5;

    scored.push({ product, score });
  }

  scored.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name));
  return scored.map((entry) => entry.product);
}

/**
 * Matches active managed categories against a search query.
 */
export function searchCategories(
  categories: ManagedCategory[],
  rawQuery: string,
): ManagedCategory[] {
  const normalized = rawQuery.trim().toLowerCase();
  if (!normalized) return [];

  const tokens = tokenize(normalized);
  return categories.filter((cat) => {
    if (cat.isActive === false) return false;
    const hay = `${cat.name} ${cat.shortName} ${cat.tagline} ${cat.subcategories.join(' ')}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

export function loadRecentSearches(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 6)
      : [];
  } catch {
    return [];
  }
}

export function saveRecentSearch(term: string): string[] {
  const cleaned = term.trim();
  const current = loadRecentSearches();
  if (!cleaned) return current;
  const next = [cleaned, ...current.filter((t) => t.toLowerCase() !== cleaned.toLowerCase())].slice(
    0,
    6,
  );
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}

export function clearStoredRecentSearches(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    // ignore
  }
}
