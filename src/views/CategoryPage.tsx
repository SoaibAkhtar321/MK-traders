'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, type ReadonlyURLSearchParams } from 'next/navigation';
import { ArrowRight, Search, SlidersHorizontal, X } from 'lucide-react';
import { ProductCard } from '../components/ProductCard';
import { ResilientImage } from '../components/ResilientImage';
import { SearchParamsSync } from '../components/SearchParamsSync';
import { SeoHead } from '../components/SeoHead';
import { useStore } from '../context/StoreContext';
import { CATEGORY_THEMES } from '../data/categories';
import { getProductsByCategory } from '../data/products';
import { useSearchParamUpdater } from '../lib/navigation';
import { searchProducts } from '../lib/search';
import { CategoryInfo, CategorySlug, Product } from '../types/store';

type PriceFilter = 'all' | 'under_500' | '500_1500' | '1500_5000' | 'above_5000';
type AvailabilityFilter = 'all' | 'in_stock' | 'bulk_enquiry';
type SortOption = 'featured' | 'price_asc' | 'price_desc' | 'name_asc';
type PackTierFilter = 'all' | 'retail' | 'bulk';

const PAGE_SIZE = 8;

function matchesPackTier(product: Product, tier: PackTierFilter): boolean {
  if (tier === 'all') return true;
  if (tier === 'bulk') {
    return product.variants.some(
      (v) =>
        v.isBulkPack ||
        /25 kg|50 kg|quintal|tonne|drum|dozen|carton|wholesale|box|pack \(6/i.test(v.label),
    );
  }
  return product.variants.some(
    (v) =>
      !v.isBulkPack &&
      !/quintal|tonne|50 kg|drum|carton|dealer box|wholesale/i.test(v.label),
  );
}

export function CategoryPage({
  slug: propSlug,
  initialCategory,
  initialCategoryProducts,
}: {
  slug?: string;
  initialCategory?: CategoryInfo;
  initialCategoryProducts?: Product[];
} = {}) {
  const params = useParams<{ slug?: string | string[] }>();
  const rawSlug = propSlug ?? params?.slug;
  const slug = Array.isArray(rawSlug) ? rawSlug[0] : rawSlug;
  const setSearchParams = useSearchParamUpdater();
  const { products, catalogLoading, managedCategories, openQuoteModal, formatPrice } = useStore();

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const resolvedSlug = slug === 'brass-utensils' ? 'copper-brass' : slug;
  const category = useMemo(
    () =>
      activeCategories.find((c) => c.slug === (resolvedSlug as CategorySlug)) ??
      (initialCategory?.slug === resolvedSlug ? initialCategory : undefined),
    [activeCategories, resolvedSlug, initialCategory],
  );

  const [selectedSub, setSelectedSub] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [unitFilter, setUnitFilter] = useState<string>('all');
  const [sizeFilter, setSizeFilter] = useState<string>('all');
  const [colorFilter, setColorFilter] = useState<string>('all');
  const [packTierFilter, setPackTierFilter] = useState<PackTierFilter>('all');
  const [priceFilter, setPriceFilter] = useState<PriceFilter>('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<AvailabilityFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('featured');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const handleSearchParamsSync = useCallback((sp: ReadonlyURLSearchParams) => {
    setSelectedSub(sp.get('sub') || 'all');
  }, []);

  useEffect(() => {
    const urlSub =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('sub') || 'all'
        : 'all';
    setSelectedSub(urlSub);
    setSearchQuery('');
    setUnitFilter('all');
    setSizeFilter('all');
    setColorFilter('all');
    setPackTierFilter('all');
    setPriceFilter('all');
    setAvailabilityFilter('all');
    setSortBy('featured');
    setVisibleCount(PAGE_SIZE);
    setMobileFiltersOpen(false);
  }, [resolvedSlug]);

  const allCategoryProducts = useMemo(() => {
    if (!category) return [];
    const fromContext = getProductsByCategory(category.slug, products);
    if (!initialCategoryProducts || initialCategoryProducts.length === 0) {
      return fromContext;
    }
    const mergedById = new Map<string, Product>();
    for (const p of initialCategoryProducts) {
      if ((p.status || 'published') === 'published' && p.category === category.slug) {
        mergedById.set(p.id, p);
      }
    }
    for (const p of fromContext) {
      mergedById.set(p.id, p);
    }
    return Array.from(mergedById.values());
  }, [category, products, initialCategoryProducts]);

  // Dynamic category-specific filter facets derived strictly from actual configured product data
  const packagingOptions = useMemo(() => {
    const set = new Set<string>();
    allCategoryProducts.forEach((p) => {
      p.variants.forEach((v) => set.add(v.label));
    });
    return Array.from(set);
  }, [allCategoryProducts]);

  const availableSizes = useMemo(() => {
    const set = new Set<string>();
    allCategoryProducts.forEach((p) => {
      (p.sizes || []).forEach((sz) => set.add(sz));
    });
    return Array.from(set);
  }, [allCategoryProducts]);

  const availableColors = useMemo(() => {
    const map = new Map<string, string>();
    allCategoryProducts.forEach((p) => {
      (p.colors || []).forEach((c) => {
        if (!map.has(c.name)) map.set(c.name, c.hex);
      });
    });
    return Array.from(map.entries()).map(([name, hex]) => ({ name, hex }));
  }, [allCategoryProducts]);

  const categoryProducts = useMemo(() => {
    if (!category) return [];
    const basePool = searchQuery.trim()
      ? searchProducts(allCategoryProducts, searchQuery)
      : allCategoryProducts;

    const filtered = basePool.filter((item) => {
      if (selectedSub !== 'all' && item.subcategory !== selectedSub) return false;
      if (availabilityFilter !== 'all' && item.availability !== availabilityFilter) return false;
      if (unitFilter !== 'all' && !item.variants.some((v) => v.label === unitFilter)) {
        return false;
      }
      if (sizeFilter !== 'all' && !(item.sizes || []).includes(sizeFilter)) {
        return false;
      }
      if (colorFilter !== 'all' && !(item.colors || []).some((c) => c.name === colorFilter)) {
        return false;
      }
      if (!matchesPackTier(item, packTierFilter)) {
        return false;
      }

      const basePrice = item.variants[0]?.priceINR ?? 0;
      if (priceFilter === 'under_500' && basePrice >= 500) return false;
      if (priceFilter === '500_1500' && (basePrice < 500 || basePrice > 1500)) return false;
      if (priceFilter === '1500_5000' && (basePrice < 1500 || basePrice > 5000)) return false;
      if (priceFilter === 'above_5000' && basePrice <= 5000) return false;

      return true;
    });

    const sorted = [...filtered];
    if (sortBy === 'price_asc') {
      sorted.sort((a, b) => (a.variants[0]?.priceINR ?? 0) - (b.variants[0]?.priceINR ?? 0));
    }
    if (sortBy === 'price_desc') {
      sorted.sort((a, b) => (b.variants[0]?.priceINR ?? 0) - (a.variants[0]?.priceINR ?? 0));
    }
    if (sortBy === 'name_asc') {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
    return sorted;
  }, [
    allCategoryProducts,
    category,
    selectedSub,
    availabilityFilter,
    unitFilter,
    sizeFilter,
    colorFilter,
    packTierFilter,
    priceFilter,
    searchQuery,
    sortBy,
  ]);

  const handleSubChange = (sub: string) => {
    setSelectedSub(sub);
    setVisibleCount(PAGE_SIZE);
    const next = new URLSearchParams(
      typeof window !== 'undefined' ? window.location.search : '',
    );
    if (sub === 'all') next.delete('sub');
    else next.set('sub', sub);
    setSearchParams(next);
  };

  const resetAllFilters = () => {
    setSelectedSub('all');
    setSearchQuery('');
    setUnitFilter('all');
    setSizeFilter('all');
    setColorFilter('all');
    setPackTierFilter('all');
    setPriceFilter('all');
    setAvailabilityFilter('all');
    setSortBy('featured');
    setVisibleCount(PAGE_SIZE);
    setSearchParams({});
  };

  if (!category) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-20 text-center">
        <SeoHead
          title="Category Not Found | MK Traders"
          description="The requested product category could not be found. Browse all active MK Traders categories."
          path="/categories"
          noIndex
        />
        <h1 className="text-3xl font-bold text-[#141914] mb-3">Category Not Found</h1>
        <p className="text-sm text-[#2E352D] mb-6">
          The product category you requested could not be found. Browse all active marketplace categories below.
        </p>
        <Link
          href="/categories"
          className="inline-block px-6 py-3 rounded-md bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
        >
          View All Categories
        </Link>
      </section>
    );
  }

  const theme = CATEGORY_THEMES[category.slug] || {
    surfaceClass: 'bg-[#F8F6F1]',
    tileBgClass: 'bg-[#F8F6F1]',
    textClass: 'text-[#141914]',
    mutedClass: 'text-[#2E352D]',
    accentClass: 'text-[#173F32]',
    borderClass: 'border-[#E2DACB]',
    tradeNote: 'Retail & Bulk Options',
  };
  const siblingCategories = activeCategories.filter((c) => c.slug !== category.slug);
  const lowestVariant = allCategoryProducts.reduce((best, p) => {
    const first = p.variants[0];
    return first && (!best || first.priceINR < best.priceINR) ? first : best;
  }, allCategoryProducts[0]?.variants[0]);

  const hasFilters =
    selectedSub !== 'all' ||
    searchQuery.trim() !== '' ||
    unitFilter !== 'all' ||
    sizeFilter !== 'all' ||
    colorFilter !== 'all' ||
    packTierFilter !== 'all' ||
    priceFilter !== 'all' ||
    availabilityFilter !== 'all';

  const displayedProducts = categoryProducts.slice(0, visibleCount);
  const hasMore = visibleCount < categoryProducts.length;

  const packDropdownLabel =
    category.slug === 'gate-hardware'
      ? 'Dimension / Pack Option'
      : category.slug === 'copper-brass'
      ? 'Unit / Set / Carton'
      : category.slug === 'clothing'
      ? 'Purchase Format'
      : 'Pack Size / Weight';

  const filterSidebarContent = (
    <div className="space-y-5">
      {/* Search within category */}
      <div>
        <label
          htmlFor="cat-search-sidebar"
          className="block text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2"
        >
          Search in {category.shortName}
        </label>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="cat-search-sidebar"
            type="search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            placeholder={`Search ${category.shortName.toLowerCase()}...`}
            className="w-full h-9 pl-8 pr-8 rounded-md bg-[#F8F6F1] border border-[#DDD5C5] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear category search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#2E352D]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Subcategories */}
      <div className="pt-4 border-t border-[#EFEAE0]">
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Subcategory
        </h3>
        <div className="space-y-2">
          <label className="flex items-center justify-between text-xs text-[#2E352D] cursor-pointer hover:text-[#173F32]">
            <span className="flex items-center gap-2">
              <input
                type="radio"
                name="cat-subcategory"
                checked={selectedSub === 'all'}
                onChange={() => handleSubChange('all')}
                className="w-4 h-4 accent-[#173F32] cursor-pointer"
              />
              <span className="font-medium">All {category.shortName}</span>
            </span>
            <span className="text-[11px] text-[#3B433A] tabular-nums">{allCategoryProducts.length}</span>
          </label>
          {category.subcategories.map((sub) => {
            const subCount = allCategoryProducts.filter((p) => p.subcategory === sub).length;
            return (
              <label
                key={sub}
                className="flex items-center justify-between text-xs text-[#2E352D] cursor-pointer hover:text-[#173F32]"
              >
                <span className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="cat-subcategory"
                    checked={selectedSub === sub}
                    onChange={() => handleSubChange(sub)}
                    className="w-4 h-4 accent-[#173F32] cursor-pointer"
                  />
                  <span className="font-medium">{sub}</span>
                </span>
                <span className="text-[11px] text-[#3B433A] tabular-nums">{subCount}</span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Category-Specific Filter: Sizes (Clothing) */}
      {availableSizes.length > 0 && (
        <div className="pt-4 border-t border-[#EFEAE0]">
          <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
            Size
          </h3>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSizeFilter('all')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold border cursor-pointer ${
                sizeFilter === 'all'
                  ? 'bg-[#173F32] border-[#173F32] text-white'
                  : 'bg-[#F8F6F1] border-[#DDD5C5] text-[#141914]'
              }`}
            >
              All
            </button>
            {availableSizes.map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => {
                  setSizeFilter(sizeFilter === sz ? 'all' : sz);
                  setVisibleCount(PAGE_SIZE);
                }}
                className={`min-w-[36px] px-2.5 py-1 rounded-md text-xs font-semibold border cursor-pointer ${
                  sizeFilter === sz
                    ? 'bg-[#173F32] border-[#173F32] text-white'
                    : 'bg-white border-[#DDD5C5] text-[#141914] hover:border-[#173F32]'
                }`}
              >
                {sz}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Category-Specific Filter: Colours (Clothing / Finishes) */}
      {availableColors.length > 0 && (
        <div className="pt-4 border-t border-[#EFEAE0]">
          <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
            Colour / Finish
          </h3>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setColorFilter('all')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold border cursor-pointer ${
                colorFilter === 'all'
                  ? 'bg-[#173F32] border-[#173F32] text-white'
                  : 'bg-[#F8F6F1] border-[#DDD5C5] text-[#141914]'
              }`}
            >
              All
            </button>
            {availableColors.map((col) => (
              <button
                key={col.name}
                type="button"
                onClick={() => {
                  setColorFilter(colorFilter === col.name ? 'all' : col.name);
                  setVisibleCount(PAGE_SIZE);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium border inline-flex items-center gap-1.5 cursor-pointer ${
                  colorFilter === col.name
                    ? 'bg-[#173F32] border-[#173F32] text-white'
                    : 'bg-white border-[#DDD5C5] text-[#141914] hover:border-[#173F32]'
                }`}
              >
                {col.hex && (
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                    style={{ backgroundColor: col.hex }}
                    aria-hidden="true"
                  />
                )}
                <span>{col.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Category-Specific Filter: Retail vs Bulk Order Format */}
      <div className="pt-4 border-t border-[#EFEAE0]">
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Order Format
        </h3>
        <div className="space-y-2">
          {(
            [
              { id: 'all', label: 'All Pack Options' },
              { id: 'retail', label: 'Single / Retail Packs' },
              { id: 'bulk', label: 'Bulk Sacks / Cartons / Boxes' },
            ] as { id: PackTierFilter; label: string }[]
          ).map((opt) => (
            <label key={opt.id} className="flex items-center gap-2 text-xs text-[#2E352D] cursor-pointer">
              <input
                type="radio"
                name="cat-pack-tier"
                checked={packTierFilter === opt.id}
                onChange={() => {
                  setPackTierFilter(opt.id);
                  setVisibleCount(PAGE_SIZE);
                }}
                className="w-4 h-4 accent-[#173F32] cursor-pointer"
              />
              <span className="font-medium">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Price Range */}
      <div className="pt-4 border-t border-[#EFEAE0]">
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Price Range
        </h3>
        <div className="space-y-2">
          {(
            [
              { id: 'all', label: 'All Prices' },
              { id: 'under_500', label: 'Under ₹500' },
              { id: '500_1500', label: '₹500 – ₹1,500' },
              { id: '1500_5000', label: '₹1,500 – ₹5,000' },
              { id: 'above_5000', label: 'Above ₹5,000' },
            ] as { id: PriceFilter; label: string }[]
          ).map((opt) => (
            <label key={opt.id} className="flex items-center gap-2 text-xs text-[#2E352D] cursor-pointer">
              <input
                type="radio"
                name="cat-price-filter"
                checked={priceFilter === opt.id}
                onChange={() => {
                  setPriceFilter(opt.id);
                  setVisibleCount(PAGE_SIZE);
                }}
                className="w-4 h-4 accent-[#173F32] cursor-pointer"
              />
              <span className="font-medium">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Availability */}
      <div className="pt-4 border-t border-[#EFEAE0]">
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Availability
        </h3>
        <div className="space-y-2">
          {(
            [
              { id: 'all', label: 'All Listings' },
              { id: 'in_stock', label: 'In Stock' },
              { id: 'bulk_enquiry', label: 'Bulk Ready' },
            ] as { id: AvailabilityFilter; label: string }[]
          ).map((opt) => (
            <label key={opt.id} className="flex items-center gap-2 text-xs text-[#2E352D] cursor-pointer">
              <input
                type="radio"
                name="cat-avail-filter"
                checked={availabilityFilter === opt.id}
                onChange={() => {
                  setAvailabilityFilter(opt.id);
                  setVisibleCount(PAGE_SIZE);
                }}
                className="w-4 h-4 accent-[#173F32] cursor-pointer"
              />
              <span className="font-medium">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Specific Pack / Variant Dropdown */}
      {packagingOptions.length > 0 && (
        <div className="pt-4 border-t border-[#EFEAE0]">
          <label
            htmlFor="cat-pack-select"
            className="block text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2"
          >
            {packDropdownLabel}
          </label>
          <select
            id="cat-pack-select"
            value={unitFilter}
            onChange={(e) => {
              setUnitFilter(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            className="w-full h-9 px-2.5 rounded-md bg-[#F8F6F1] border border-[#DDD5C5] text-xs font-medium text-[#141914] cursor-pointer"
          >
            <option value="all">All Options</option>
            {packagingOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </div>
      )}

      {hasFilters && (
        <button
          type="button"
          onClick={resetAllFilters}
          className="w-full py-2 rounded-md border border-[#173F32] text-xs font-semibold text-[#173F32] hover:bg-[#EDF3EF] transition-colors cursor-pointer"
        >
          Reset All Filters
        </button>
      )}
    </div>
  );

  return (
    <div className="bg-[#F8F6F1] pb-12">
      <SearchParamsSync onChange={handleSearchParamsSync} />
      <SeoHead
        title={category.seoTitle}
        description={category.seoDescription}
        path={`/category/${category.slug}`}
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'All Categories', path: '/categories' },
          { name: category.name, path: `/category/${category.slug}` },
        ]}
        structuredData={{
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: category.name,
          description: category.seoDescription,
        }}
      />

      {/* Compact Marketplace Category Banner */}
      <section className="pt-4 pb-3">
        <div className="mk-container">
          <nav aria-label="Breadcrumb" className="text-xs text-[#2E352D] mb-3 flex items-center gap-2">
            <Link href="/" className="hover:text-[#173F32]">Home</Link>
            <span aria-hidden="true">/</span>
            <Link href="/categories" className="hover:text-[#173F32]">Categories</Link>
            <span aria-hidden="true">/</span>
            <span className="font-semibold text-[#141914]">{category.name}</span>
          </nav>

          <div className={`rounded-xl overflow-hidden border ${theme.borderClass} ${theme.surfaceClass} grid grid-cols-1 lg:grid-cols-12 items-stretch`}>
            <div className="lg:col-span-8 p-3.5 sm:p-6 flex flex-col justify-center min-w-0">
              <div className={`flex flex-wrap items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs font-bold mb-1 sm:mb-1.5 ${theme.accentClass}`}>
                <span>{category.name}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{allCategoryProducts.length} Products</span>
                {lowestVariant && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      From {formatPrice(lowestVariant.priceINR)}
                    </span>
                  </>
                )}
              </div>

              <h1 className="text-xl sm:text-3xl font-bold text-[#141914] mb-1.5 sm:mb-2">
                {category.name}
              </h1>
              <p className="text-xs sm:text-sm text-[#2E352D] leading-relaxed max-w-2xl mb-3 sm:mb-4 line-clamp-2 sm:line-clamp-none">
                {category.tagline}
              </p>

              {/* Quick Subcategory Filter Tabs */}
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => handleSubChange('all')}
                  className={`px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-md text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer ${
                    selectedSub === 'all'
                      ? 'bg-[#173F32] text-white'
                      : 'bg-white border border-[#DED7C8] text-[#141914] hover:border-[#173F32]'
                  }`}
                >
                  All ({allCategoryProducts.length})
                </button>
                {category.subcategories.map((sub) => {
                  const subCount = allCategoryProducts.filter((p) => p.subcategory === sub).length;
                  return (
                    <button
                      key={sub}
                      type="button"
                      onClick={() => handleSubChange(sub)}
                      className={`px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-md text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer ${
                        selectedSub === sub
                          ? 'bg-[#173F32] text-white'
                          : 'bg-white border border-[#DED7C8] text-[#141914] hover:border-[#173F32]'
                      }`}
                    >
                      {sub} ({subCount})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-4 h-[126px] sm:h-[170px] lg:h-auto lg:min-h-[190px] bg-[#ECE4D5]">
              <ResilientImage
                src={category.heroImage}
                alt={category.heroImageAlt}
                fallbackLabel={category.name}
                width={1000}
                height={747}
                loading="eager"
                fetchPriority="high"
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </div>
      </section>

      {/* 2-Column Shopping Area: Left Filter Sidebar + Right Product Grid */}
      <section id="category-products" className="py-3">
        <div className="mk-container">
          {/* Top Utility Bar (Count + Mobile Search/Filter Trigger + Sort) */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3.5">
            <p className="text-xs sm:text-sm text-[#2E352D] tabular-nums">
              Showing <strong className="text-[#141914]">{displayedProducts.length}</strong> of{' '}
              <strong className="text-[#141914]">{categoryProducts.length}</strong> products
              {selectedSub !== 'all' ? ` in ${selectedSub}` : ''}
            </p>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMobileFiltersOpen((prev) => !prev)}
                className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-white border border-[#DDD5C5] text-xs font-semibold text-[#141914] cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#173F32]" />
                <span>Filters{hasFilters ? ' (On)' : ''}</span>
              </button>

              <label className="inline-flex items-center gap-2 bg-white border border-[#DDD5C5] rounded-md px-3 py-1.5 text-xs">
                <span className="text-[#2E352D] hidden sm:inline">Sort by:</span>
                <select
                  aria-label="Sort category products"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  className="bg-transparent font-semibold text-[#141914] focus:outline-none cursor-pointer"
                >
                  <option value="featured">Relevance</option>
                  <option value="price_asc">Price: Low to High</option>
                  <option value="price_desc">Price: High to Low</option>
                  <option value="name_asc">Name: A to Z</option>
                </select>
              </label>
            </div>
          </div>

          {/* Mobile Quick Search inside Category */}
          <div className="lg:hidden mb-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#173F32] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setVisibleCount(PAGE_SIZE);
                }}
                placeholder={`Search within ${category.name}...`}
                aria-label={`Search within ${category.name}`}
                className="w-full h-9 pl-8 pr-8 rounded-md bg-white border border-[#DDD5C5] text-xs text-[#141914] focus:border-[#173F32] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#2E352D]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Mobile Collapsible Filter Panel */}
          {mobileFiltersOpen && (
            <div className="lg:hidden bg-white rounded-xl border border-[#E2DACB] p-4 mb-4">
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#EFEAE0]">
                <span className="text-xs font-bold text-[#141914]">Filter {category.name}</span>
                <button
                  type="button"
                  onClick={() => setMobileFiltersOpen(false)}
                  aria-label="Close filters"
                  className="p-1 text-[#2E352D]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {filterSidebarContent}
            </div>
          )}

          <div className="flex items-start gap-5">
            {/* Desktop Sticky Left Filter Sidebar */}
            <aside className="hidden lg:block w-64 shrink-0 sticky top-32 bg-white rounded-xl border border-[#E2DACB] p-5">
              <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#EFEAE0]">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-[#173F32]" />
                  <span className="text-sm font-bold text-[#141914]">Filters</span>
                </div>
                {hasFilters && (
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="text-[11px] font-semibold text-[#173F32] hover:underline cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>
              {filterSidebarContent}
            </aside>

            {/* Right Product Grid */}
            <div className="flex-1 min-w-0">
              {catalogLoading && allCategoryProducts.length === 0 ? (
                <div
                  aria-label="Loading products"
                  aria-busy="true"
                  className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-3.5 lg:gap-4"
                >
                  {Array.from({ length: 8 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="bg-white rounded-xl border border-[#E2DACB] overflow-hidden animate-pulse"
                    >
                      <div className="aspect-[4/3.6] bg-[#EAE4D7]" />
                      <div className="p-3 space-y-2.5">
                        <div className="h-3 w-1/2 bg-[#EAE4D7] rounded" />
                        <div className="h-4 w-5/6 bg-[#EAE4D7] rounded" />
                        <div className="h-4 w-1/3 bg-[#EAE4D7] rounded" />
                        <div className="h-8 w-full bg-[#EFEAE0] rounded-lg mt-2" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : allCategoryProducts.length === 0 ? (
                <div className="bg-white rounded-xl border border-[#E2DACB] p-10 text-center space-y-3">
                  <p className="text-base font-bold text-[#141914]">
                    No published products in {category.name} yet
                  </p>
                  <p className="text-xs text-[#2E352D]">
                    Browse our other active marketplace divisions or submit a bulk enquiry below.
                  </p>
                  <Link
                    href="/shop"
                    className="inline-block px-5 py-2.5 rounded-md bg-[#173F32] text-white text-xs font-semibold"
                  >
                    Browse All Products
                  </Link>
                </div>
              ) : categoryProducts.length === 0 ? (
                <div className="bg-white rounded-xl border border-[#E2DACB] p-10 text-center space-y-3">
                  <p className="text-base font-bold text-[#141914]">
                    No products match your current filters
                  </p>
                  <p className="text-xs text-[#2E352D]">
                    Reset filters to browse all {allCategoryProducts.length} items in {category.name}.
                  </p>
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="px-5 py-2.5 rounded-md bg-[#173F32] text-white text-xs font-semibold cursor-pointer"
                  >
                    Reset All Filters
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-3.5 lg:gap-4">
                    {displayedProducts.map((product) => (
                      <ProductCard key={product.id} product={product} />
                    ))}
                  </div>

                  {hasMore && (
                    <div className="mt-6 text-center">
                      <button
                        type="button"
                        onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                        className="px-7 py-2.5 rounded-lg bg-white border-2 border-[#173F32] text-[#173F32] hover:bg-[#173F32] hover:text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer"
                      >
                        Load More Products ({categoryProducts.length - displayedProducts.length} remaining)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Buying Guide & Bulk Desk */}
      <section className="pt-7">
        <div className="mk-container">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-white rounded-xl border border-[#E2DACB] p-5 sm:p-6 space-y-3">
              <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#6B4C1A]">
                Category Buying Guide
              </p>
              <h2 className="text-lg sm:text-xl font-bold text-[#141914]">
                {category.seoContentHeading}
              </h2>
              {category.seoContentBody.map((para, idx) => (
                <p key={idx} className="text-xs sm:text-sm text-[#2E352D] leading-relaxed">
                  {para}
                </p>
              ))}
            </div>

            <div className="lg:col-span-5 bg-[#173F32] text-white rounded-xl p-5 sm:p-6 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#F0D89B]">
                  Bulk &amp; Wholesale Desk
                </p>
                <h3 className="text-lg font-bold text-white">{category.introHeading}</h3>
                <p className="text-xs sm:text-sm text-[#E6EFE9] leading-relaxed">
                  {category.exportFormats}
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() =>
                    openQuoteModal({
                      categorySlug: category.slug,
                      defaultType: 'wholesale',
                    })
                  }
                  className="px-5 py-2.5 rounded-md bg-[#DFC690] text-[#102B24] text-xs font-bold hover:bg-[#EAD6A8] transition-colors cursor-pointer"
                >
                  Request Custom Bulk Pricing
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Explore Other Categories */}
      <section className="pt-6">
        <div className="mk-container">
          <div className="flex items-center justify-between mb-3.5">
            <h2 className="mk-section-title font-bold text-[#141914]">
              Other Marketplace Categories
            </h2>
            <Link href="/categories" className="text-xs font-semibold text-[#173F32] hover:underline">
              View All {activeCategories.length}
            </Link>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 sm:gap-3">
            {siblingCategories.map((sib) => {
              const sibCount = getProductsByCategory(sib.slug, products).length;
              return (
                <Link
                  key={sib.slug}
                  href={`/category/${sib.slug}`}
                  className="group bg-white rounded-lg border border-[#E2DACB] hover:border-[#173F32] p-3 flex flex-col justify-between transition-colors"
                >
                  <div>
                    <div className="aspect-[16/10] rounded-md overflow-hidden bg-[#F3EFE6] mb-2.5">
                      <ResilientImage
                        src={sib.heroImage}
                        alt={sib.heroImageAlt}
                        fallbackLabel={sib.name}
                        className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                      />
                    </div>
                    <h3 className="text-sm font-bold text-[#141914] group-hover:text-[#173F32]">
                      {sib.name}
                    </h3>
                    <p className="text-[11px] text-[#2E352D] mt-0.5 tabular-nums">{sibCount} items</p>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#173F32] mt-2">
                    <span>Explore</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
