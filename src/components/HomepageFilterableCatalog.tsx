'use client';

import { useMemo, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { CategorySlug } from '../types/store';
import { ProductCard } from './ProductCard';

type PriceRange = 'all' | 'under_500' | '500_1500' | '1500_5000' | 'above_5000';
type AvailabilityFilter = 'all' | 'in_stock' | 'bulk_enquiry';
type SortKey = 'featured' | 'price_asc' | 'price_desc' | 'name_asc';

const INITIAL_COUNT = 12;

/**
 * Filterable "Products For You" marketplace catalogue section
 * featuring a sticky left filter sidebar on desktop, collapsible filter panel on mobile,
 * and a balanced 2/3/4-column vertical product grid with Load More.
 */
export function HomepageFilterableCatalog() {
  const { products, managedCategories, openQuoteModal } = useStore();
  const [selectedCategories, setSelectedCategories] = useState<CategorySlug[]>([]);
  const [priceRange, setPriceRange] = useState<PriceRange>('all');
  const [availability, setAvailability] = useState<AvailabilityFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('featured');
  const [visibleCount, setVisibleCount] = useState(INITIAL_COUNT);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const toggleCategory = (slug: CategorySlug) => {
    setVisibleCount(INITIAL_COUNT);
    setSelectedCategories((prev) =>
      prev.includes(slug) ? prev.filter((c) => c !== slug) : [...prev, slug],
    );
  };

  const resetFilters = () => {
    setSelectedCategories([]);
    setPriceRange('all');
    setAvailability('all');
    setSortBy('featured');
    setVisibleCount(INITIAL_COUNT);
  };

  const filteredProducts = useMemo(() => {
    const matched = products.filter((p) => {
      if (selectedCategories.length > 0 && !selectedCategories.includes(p.category)) {
        return false;
      }
      if (availability !== 'all' && p.availability !== availability) {
        return false;
      }
      const price = p.variants[0]?.priceINR ?? 0;
      if (priceRange === 'under_500' && price >= 500) return false;
      if (priceRange === '500_1500' && (price < 500 || price > 1500)) return false;
      if (priceRange === '1500_5000' && (price < 1500 || price > 5000)) return false;
      if (priceRange === 'above_5000' && price <= 5000) return false;
      return true;
    });

    const sorted = [...matched];
    if (sortBy === 'price_asc') {
      sorted.sort((a, b) => (a.variants[0]?.priceINR ?? 0) - (b.variants[0]?.priceINR ?? 0));
    } else if (sortBy === 'price_desc') {
      sorted.sort((a, b) => (b.variants[0]?.priceINR ?? 0) - (a.variants[0]?.priceINR ?? 0));
    } else if (sortBy === 'name_asc') {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      const buckets = activeCategories.map((c) => sorted.filter((p) => p.category === c.slug));
      const interleaved: typeof sorted = [];
      const maxLen = Math.max(0, ...buckets.map((b) => b.length));
      for (let i = 0; i < maxLen; i += 1) {
        buckets.forEach((b) => {
          if (b[i]) interleaved.push(b[i]);
        });
      }
      return interleaved;
    }
    return sorted;
  }, [products, activeCategories, selectedCategories, priceRange, availability, sortBy]);

  const hasFilters =
    selectedCategories.length > 0 || priceRange !== 'all' || availability !== 'all';

  const visibleProducts = filteredProducts.slice(0, visibleCount);
  const hasMore = visibleCount < filteredProducts.length;

  const filterContent = (
    <div className="space-y-5">
      {/* Category Checkboxes */}
      <div>
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Category
        </h3>
        <div className="space-y-2">
          {activeCategories.map((cat) => {
            const count = products.filter((p) => p.category === cat.slug).length;
            const checked = selectedCategories.includes(cat.slug);
            return (
              <label
                key={cat.slug}
                className="flex items-center justify-between gap-2 text-xs text-[#2E352D] cursor-pointer hover:text-[#173F32]"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCategory(cat.slug)}
                    className="w-4 h-4 rounded accent-[#173F32] cursor-pointer"
                  />
                  <span className="truncate font-medium">{cat.name}</span>
                </span>
                <span className="text-[11px] text-[#3B433A] tabular-nums">{count}</span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Price Range Radios */}
      <div className="pt-4 border-t border-[#EFEAE0]">
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Price Range (INR)
        </h3>
        <div className="space-y-2">
          {(
            [
              { id: 'all', label: 'All Prices' },
              { id: 'under_500', label: 'Under ₹500' },
              { id: '500_1500', label: '₹500 – ₹1,500' },
              { id: '1500_5000', label: '₹1,500 – ₹5,000' },
              { id: 'above_5000', label: 'Above ₹5,000' },
            ] as { id: PriceRange; label: string }[]
          ).map((opt) => (
            <label
              key={opt.id}
              className="flex items-center gap-2 text-xs text-[#2E352D] cursor-pointer hover:text-[#173F32]"
            >
              <input
                type="radio"
                name="home-price-range"
                checked={priceRange === opt.id}
                onChange={() => {
                  setPriceRange(opt.id);
                  setVisibleCount(INITIAL_COUNT);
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
              { id: 'in_stock', label: 'In Stock (Ready to Order)' },
              { id: 'bulk_enquiry', label: 'Bulk Ready Lots' },
            ] as { id: AvailabilityFilter; label: string }[]
          ).map((opt) => (
            <label
              key={opt.id}
              className="flex items-center gap-2 text-xs text-[#2E352D] cursor-pointer hover:text-[#173F32]"
            >
              <input
                type="radio"
                name="home-availability"
                checked={availability === opt.id}
                onChange={() => {
                  setAvailability(opt.id);
                  setVisibleCount(INITIAL_COUNT);
                }}
                className="w-4 h-4 accent-[#173F32] cursor-pointer"
              />
              <span className="font-medium">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>

      {hasFilters && (
        <button
          type="button"
          onClick={resetFilters}
          className="w-full py-2 rounded-md border border-[#173F32] text-xs font-semibold text-[#173F32] hover:bg-[#EDF3EF] transition-colors cursor-pointer"
        >
          Clear All Filters
        </button>
      )}
    </div>
  );

  return (
    <section
      aria-label="Products For You"
      className="bg-[#F8F6F1] border-t border-[#E6DFD2] py-5 sm:py-7"
    >
      <div className="mk-container">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-4">
          <div>
            <h2 className="mk-section-title font-bold text-[#141914]">
              Products For You
            </h2>
            <p className="text-xs text-[#2E352D] mt-0.5 tabular-nums">
              Showing {visibleProducts.length} of {filteredProducts.length} curated marketplace products
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((prev) => !prev)}
              className="lg:hidden inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-white border border-[#DFD8CA] text-xs font-semibold text-[#141914]"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#173F32]" />
              <span>Filters{hasFilters ? ' (Active)' : ''}</span>
            </button>

            <label className="inline-flex items-center gap-2 bg-white border border-[#DFD8CA] rounded-md px-3 py-1.5 text-xs">
              <span className="text-[#2E352D] hidden sm:inline">Sort by:</span>
              <select
                aria-label="Sort products"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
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

        {/* Mobile Collapsible Filter Panel */}
        {mobileFiltersOpen && (
          <div className="lg:hidden bg-white rounded-lg border border-[#E2DACB] p-4 mb-4">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#EFEAE0]">
              <span className="text-xs font-bold text-[#141914]">Filter Products</span>
              <button
                type="button"
                onClick={() => setMobileFiltersOpen(false)}
                className="p-1 text-[#2E352D]"
                aria-label="Close filters"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {filterContent}
          </div>
        )}

        <div className="flex items-start gap-5">
          {/* Desktop Left Filter Sidebar */}
          <aside className="hidden lg:block w-64 shrink-0 sticky top-32 bg-white rounded-lg border border-[#E2DACB] p-5">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#EFEAE0]">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[#173F32]" />
                <span className="text-sm font-bold text-[#141914]">Filters</span>
              </div>
              {hasFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-[11px] font-semibold text-[#173F32] hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
            {filterContent}
          </aside>

          {/* Right Marketplace Product Grid */}
          <div className="flex-1 min-w-0">
            {products.length === 0 ? (
              <div className="bg-white rounded-lg border border-[#E2DACB] p-10 text-center space-y-3">
                <p className="text-base font-bold text-[#141914]">Products coming soon</p>
                <p className="text-xs text-[#2E352D]">
                  Our catalogue is being updated. Request a bulk quote and our trade desk will
                  share current availability.
                </p>
                <button
                  type="button"
                  onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                  className="px-5 py-2.5 rounded-md bg-[#173F32] text-white text-xs font-semibold cursor-pointer"
                >
                  Request Bulk Quote
                </button>
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="bg-white rounded-lg border border-[#E2DACB] p-10 text-center space-y-3">
                <p className="text-base font-bold text-[#141914]">
                  No products match your selected filters
                </p>
                <p className="text-xs text-[#2E352D]">
                  Try clearing one or more filters to browse all {products.length} items.
                </p>
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-5 py-2.5 rounded-md bg-[#173F32] text-white text-xs font-semibold cursor-pointer"
                >
                  Reset All Filters
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-3.5 lg:gap-4">
                  {visibleProducts.map((product) => (
                    <ProductCard key={product.id} product={product} />
                  ))}
                </div>

                {hasMore && (
                  <div className="mt-6 text-center">
                    <button
                      type="button"
                      onClick={() => setVisibleCount((prev) => prev + 12)}
                      className="px-7 py-2.5 rounded-lg bg-white border-2 border-[#173F32] text-[#173F32] hover:bg-[#173F32] hover:text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer"
                    >
                      Load More Products ({filteredProducts.length - visibleProducts.length} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
