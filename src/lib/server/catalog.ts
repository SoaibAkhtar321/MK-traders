import { CATEGORIES } from '../../data/categories';
import { PRODUCTS, getRelatedProducts } from '../../data/products';
import type { CategoryInfo, CategorySlug, Product } from '../../types/store';

/**
 * Server-side catalog data access layer for MK Traders Server Components,
 * `generateMetadata()`, `generateStaticParams()`, and dynamic `sitemap.ts`.
 *
 * Uses live Supabase REST read (public anon key, RLS-enforced) when configured,
 * and falls back seamlessly to the verified catalog dataset when Supabase env vars
 * are not yet provisioned. Never invents prices, stock, or ratings.
 */

function getSupabasePublicConfig(): { url: string; anonKey: string } | null {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!url || !anonKey || !/^https?:\/\//i.test(url) || url.includes('your-project')) {
    return null;
  }
  return { url: url.replace(/\/+$/, ''), anonKey };
}

export async function getServerCatalog(): Promise<Product[]> {
  const fallback = PRODUCTS.filter((p) => (p.status || 'published') === 'published');
  const sb = getSupabasePublicConfig();
  if (!sb) return fallback;

  try {
    const res = await fetch(
      `${sb.url}/rest/v1/products?select=*&status=eq.published&order=created_at.asc`,
      {
        headers: {
          apikey: sb.anonKey,
          Authorization: `Bearer ${sb.anonKey}`,
        },
        next: { revalidate: 120 },
      },
    );

    if (!res.ok) return fallback;
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows) || rows.length === 0) return fallback;

    const seededBySlug = new Map(fallback.map((p) => [p.slug, p]));
    const merged: Product[] = [];

    for (const row of rows) {
      const slug = String(row.slug || '');
      const seeded = seededBySlug.get(slug);
      if (seeded) {
        const mappedAvailability =
          row.availability === 'in_stock' ||
          row.availability === 'bulk_enquiry' ||
          row.availability === 'out_of_stock'
            ? row.availability
            : typeof row.in_stock === 'boolean'
            ? row.in_stock
              ? 'in_stock'
              : 'out_of_stock'
            : seeded.availability;

        merged.push({
          ...seeded,
          name: typeof row.name === 'string' && row.name ? row.name : seeded.name,
          shortSubtitle:
            typeof row.short_subtitle === 'string' && row.short_subtitle
              ? row.short_subtitle
              : typeof row.short_description === 'string' && row.short_description
              ? row.short_description
              : seeded.shortSubtitle,
          description:
            typeof row.description === 'string' && row.description
              ? row.description
              : seeded.description,
          availability: mappedAvailability,
        });
      }
    }

    return merged.length > 0 ? merged : fallback;
  } catch {
    return fallback;
  }
}

export async function getServerCategories(): Promise<CategoryInfo[]> {
  return CATEGORIES;
}

export async function getServerProductBySlug(slug: string): Promise<Product | null> {
  const catalog = await getServerCatalog();
  return catalog.find((p) => p.slug === slug) || null;
}

export async function getServerCategoryBySlug(slug: string): Promise<CategoryInfo | null> {
  const categories = await getServerCategories();
  return categories.find((c) => c.slug === slug) || null;
}

export async function getServerProductsByCategory(slug: CategorySlug): Promise<Product[]> {
  const catalog = await getServerCatalog();
  return catalog.filter((p) => p.category === slug);
}

export async function getServerRelatedProducts(product: Product, limit = 4): Promise<Product[]> {
  return getRelatedProducts(product, limit);
}
