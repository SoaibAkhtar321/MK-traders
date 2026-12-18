'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { type ReadonlyURLSearchParams } from 'next/navigation';
import { Clock, Heart, Search, SlidersHorizontal, Tag, X } from 'lucide-react';
import { ProductCard } from '../components/ProductCard';
import { SearchParamsSync } from '../components/SearchParamsSync';
import { SeoHead } from '../components/SeoHead';
import { useStore } from '../context/StoreContext';
import { useSearchParamUpdater } from '../lib/navigation';
import {
  loadRecentSearches,
  POPULAR_SEARCH_TERMS,
  saveRecentSearch,
  searchCategories,
  searchProducts,
} from '../lib/search';
import { CategorySlug } from '../types/store';

type SortOption = 'featured' | 'price_asc' | 'price_desc' | 'name_asc';
type PriceBand = 'all' | 'under_500' | '500_1500' | '1500_5000' | 'above_5000';
type CollectionFilter = 'all' | 'new' | 'popular';

const PAGE_SIZE = 16;

export function ShopPage() {
  const setSearchParams = useSearchParamUpdater();
  const {
    products: allProducts,
    catalogLoading,
    managedCategories,
    likedProductIds,
    likedCount,
  } = useStore();

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const [selectedCategory, setSelectedCategory] = useState<CategorySlug | 'all'>('all');
  const [collectionFilter, setCollectionFilter] = useState<CollectionFilter>('all');
  const [savedOnly, setSavedOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [priceBand, setPriceBand] = useState<PriceBand>('all');
  const [sortBy, setSortBy] = useState<SortOption>('featured');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);

  useEffect(() => {
    setRecentSearches(loadRecentSearches());
  }, []);

  const handleSearchParamsSync = useCallback((sp: ReadonlyURLSearchParams) => {
    setSavedOnly(sp.get('saved') === '1');
    const urlQuery = sp.get('q') || '';
    setSearchQuery(urlQuery);
    if (urlQuery.trim()) {
      setRecentSearches(saveRecentSearch(urlQuery));
    }
    const catParam = (sp.get('category') as CategorySlug | 'all') || 'all';
    setSelectedCategory(catParam);
    const filterParam = (sp.get('filter') as CollectionFilter) || 'all';
    setCollectionFilter(filterParam === 'new' || filterParam === 'popular' ? filterParam : 'all');
    setVisibleCount(PAGE_SIZE);
  }, []);

  const updateQueryParam = (val: string) => {
    setSearchQuery(val);
    setVisibleCount(PAGE_SIZE);
    const next = new URLSearchParams(
      typeof window !== 'undefined' ? window.location.search : '',
    );
    if (val.trim()) next.set('q', val.trim());
    else next.delete('q');
    setSearchParams(next);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = searchQuery.trim();
    if (cleaned) {
      setRecentSearches(saveRecentSearch(cleaned));
    }
    updateQueryParam(cleaned);
  };

  const handleCategoryChange = (cat: CategorySlug | 'all') => {
    setSelectedCategory(cat);
    setVisibleCount(PAGE_SIZE);
    const next = new URLSearchParams(
      typeof window !== 'undefined' ? window.location.search : '',
    );
    if (cat === 'all') next.delete('category');
    else next.set('category', cat);
    setSearchParams(next);
  };

  const handleCollectionFilterChange = (f: CollectionFilter) => {
    const nextVal = collectionFilter === f ? 'all' : f;
    setCollectionFilter(nextVal);
    setVisibleCount(PAGE_SIZE);
    const next = new URLSearchParams(
      typeof window !== 'undefined' ? window.location.search : '',
    );
    if (nextVal === 'all') next.delete('filter');
    else next.set('filter', nextVal);
    setSearchParams(next);
  };

  const handleToggleSavedOnly = () => {
    const nextVal = !savedOnly;
    setSavedOnly(nextVal);
    setVisibleCount(PAGE_SIZE);
    const next = new URLSearchParams(
      typeof window !== 'undefined' ? window.location.search : '',
    );
    if (nextVal) next.set('saved', '1');
    else next.delete('saved');
    setSearchParams(next);
  };

  const resetFilters = () => {
    setSelectedCategory('all');
    setCollectionFilter('all');
    setSavedOnly(false);
    setSearchQuery('');
    setPriceBand('all');
    setSortBy('featured');
    setVisibleCount(PAGE_SIZE);
    setSearchParams({});
  };

  const matchedCategories = useMemo(() => {
    if (!searchQuery.trim()) return [];
    return searchCategories(activeCategories, searchQuery);
  }, [activeCategories, searchQuery]);

  const filteredProducts = useMemo(() => {
    const basePool = searchQuery.trim()
      ? searchProducts(allProducts, searchQuery)
      : allProducts;

    const matched = basePool.filter((product) => {
      if (savedOnly && !likedProductIds.includes(product.id)) return false;
      if (selectedCategory !== 'all' && product.category !== selectedCategory) return false;
      if (collectionFilter === 'new' && !product.isNewArrival) return false;
      if (collectionFilter === 'popular' && !product.isPopular && !product.bestseller) return false;

      const basePrice = product.variants[0]?.priceINR ?? 0;
      if (priceBand === 'under_500' && basePrice >= 500) return false;
      if (priceBand === '500_1500' && (basePrice < 500 || basePrice > 1500)) return false;
      if (priceBand === '1500_5000' && (basePrice < 1500 || basePrice > 5000)) return false;
      if (priceBand === 'above_5000' && basePrice <= 5000) return false;

      return true;
    });

    const sorted = [...matched];
    if (sortBy === 'price_asc') {
      sorted.sort((a, b) => (a.variants[0]?.priceINR ?? 0) - (b.variants[0]?.priceINR ?? 0));
    } else if (sortBy === 'price_desc') {
      sorted.sort((a, b) => (b.variants[0]?.priceINR ?? 0) - (a.variants[0]?.priceINR ?? 0));
    } else if (sortBy === 'name_asc') {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else if (!searchQuery.trim()) {
      sorted.sort((a, b) => Number(b.bestseller) - Number(a.bestseller));
    }
    return sorted;
  }, [
    allProducts,
    savedOnly,
    likedProductIds,
    selectedCategory,
    collectionFilter,
    searchQuery,
    priceBand,
    sortBy,
  ]);

  const hasActiveFilters =
    savedOnly ||
    selectedCategory !== 'all' ||
    collectionFilter !== 'all' ||
    searchQuery.trim() !== '' ||
    priceBand !== 'all';

  const displayedProducts = filteredProducts.slice(0, visibleCount);
  const hasMore = visibleCount < filteredProducts.length;

  const pageTitle = savedOnly
    ? 'My Wishlist'
    : searchQuery.trim()
    ? `Search Results for "${searchQuery.trim()}"`
    : collectionFilter === 'new'
    ? 'Recently Added Products'
    : collectionFilter === 'popular'
    ? 'Trending Products'
    : 'All Marketplace Products';

  const trimmedQuery = searchQuery.trim();
  const isFilteredShopView =
    !savedOnly &&
    (trimmedQuery !== '' || collectionFilter !== 'all' || selectedCategory !== 'all');

  const seoTitle = savedOnly
    ? 'Saved Wishlist | MK Traders'
    : trimmedQuery
    ? `Search "${trimmedQuery}" | MK Traders`
    : collectionFilter === 'popular'
    ? 'Trending Products | MK Traders'
    : collectionFilter === 'new'
    ? 'New Arrival Products | MK Traders'
    : 'Shop All Marketplace Products | MK Traders';

  const seoDescription = savedOnly
    ? 'Your saved wishlist products on MK Traders.'
    : 'Browse all MK Traders products across Basmati rice, natural honey, spices, clothing, copper & brass utensils, and gate hardware with retail & wholesale packs.';

  const sidebarContent = (
    <div className="space-y-5">
      <div>
        <label
          htmlFor="shop-search-input"
          className="block text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2"
        >
          Search Catalogue
        </label>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="shop-search-input"
            type="search"
            value={searchQuery}
            onChange={(e) => updateQueryParam(e.target.value)}
            placeholder="Search products, SKU, pack..."
            className="w-full h-9 pl-8 pr-8 rounded-md bg-[#F8F6F1] border border-[#DDD5C5] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => updateQueryParam('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#2E352D] hover:text-[#141914] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Category Radios */}
      <div className="pt-4 border-t border-[#EFEAE0]">
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Category
        </h3>
        <div className="space-y-2">
          <label className="flex items-center justify-between text-xs text-[#2E352D] cursor-pointer hover:text-[#173F32]">
            <span className="flex items-center gap-2">
              <input
                type="radio"
                name="shop-cat"
                checked={selectedCategory === 'all'}
                onChange={() => handleCategoryChange('all')}
                className="w-4 h-4 accent-[#173F32]"
              />
              <span className="font-medium">All {activeCategories.length} Categories</span>
            </span>
            <span className="text-[11px] text-[#3B433A] tabular-nums">{allProducts.length}</span>
          </label>
          {activeCategories.map((cat) => {
            const count = allProducts.filter((p) => p.category === cat.slug).length;
            return (
              <label
                key={cat.slug}
                className="flex items-center justify-between text-xs text-[#2E352D] cursor-pointer hover:text-[#173F32]"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <input
                    type="radio"
                    name="shop-cat"
                    checked={selectedCategory === cat.slug}
                    onChange={() => handleCategoryChange(cat.slug)}
                    className="w-4 h-4 accent-[#173F32]"
                  />
                  <span className="font-medium truncate">{cat.name}</span>
                </span>
                <span className="text-[11px] text-[#3B433A] tabular-nums">{count}</span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Collection */}
      <div className="pt-4 border-t border-[#EFEAE0]">
        <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#141914] mb-2.5">
          Collection
        </h3>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => handleCollectionFilterChange('popular')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
              collectionFilter === 'popular'
                ? 'bg-[#173F32] text-white'
                : 'bg-[#F8F6F1] border border-[#DDD5C5] text-[#141914]'
            }`}
          >
            Trending
          </button>
          <button
            type="button"
            onClick={() => handleCollectionFilterChange('new')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
              collectionFilter === 'new'
                ? 'bg-[#173F32] text-white'
                : 'bg-[#F8F6F1] border border-[#DDD5C5] text-[#141914]'
            }`}
          >
            New Arrivals
          </button>
          <button
            type="button"
            onClick={handleToggleSavedOnly}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
              savedOnly
                ? 'bg-[#B9382C] text-white'
                : 'bg-[#F8F6F1] border border-[#DDD5C5] text-[#141914]'
            }`}
          >
            <Heart className="w-3 h-3" fill={savedOnly ? 'currentColor' : 'none'} />
            <span>Saved ({likedCount})</span>
          </button>
        </div>
      </div>

      {/* Price Band */}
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
            ] as { id: PriceBand; label: string }[]
          ).map((opt) => (
            <label key={opt.id} className="flex items-center gap-2 text-xs text-[#2E352D] cursor-pointer">
              <input
                type="radio"
                name="shop-price"
                checked={priceBand === opt.id}
                onChange={() => {
                  setPriceBand(opt.id);
                  setVisibleCount(PAGE_SIZE);
                }}
                className="w-4 h-4 accent-[#173F32]"
              />
              <span className="font-medium">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>

      {hasActiveFilters && (
        <button
          type="button"
          onClick={resetFilters}
          className="w-full py-2 rounded-md border border-[#173F32] text-xs font-semibold text-[#173F32] hover:bg-[#EDF3EF] cursor-pointer"
        >
          Clear All Filters
        </button>
      )}
    </div>
  );

  return (
    <div className="bg-[#F8F6F1] pb-12">
      <SearchParamsSync onChange={handleSearchParamsSync} />
      <SeoHead
        title={seoTitle}
        description={seoDescription}
        path="/shop"
        noIndex={savedOnly || isFilteredShopView}
        followOnNoIndex={!savedOnly && isFilteredShopView}
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: pageTitle, path: '/shop' },
        ]}
      />

      <div className="mk-container pt-4">
        <nav aria-label="Breadcrumb" className="text-xs text-[#2E352D] mb-3 flex items-center gap-2">
          <Link href="/" className="hover:text-[#173F32]">Home</Link>
          <span aria-hidden="true">/</span>
          <span className="font-semibold text-[#141914] truncate">{pageTitle}</span>
        </nav>

        {/* Header Row + Inline Search Bar */}
        <div className="bg-white rounded-xl border border-[#E2DACB] p-3.5 sm:p-5 mb-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
            <div className="min-w-0">
              <h1 className="text-lg sm:text-2xl font-bold text-[#141914] truncate">{pageTitle}</h1>
              <p className="text-xs text-[#2E352D] mt-0.5 tabular-nums">
                Showing {displayedProducts.length} of {filteredProducts.length} products across {activeCategories.length} categories
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setMobileFiltersOpen((prev) => !prev)}
                className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#F8F6F1] border border-[#DDD5C5] text-xs font-semibold text-[#141914] cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#173F32]" />
                <span>Filters{hasActiveFilters ? ' (On)' : ''}</span>
              </button>

              <label className="inline-flex items-center gap-2 bg-[#F8F6F1] border border-[#DDD5C5] rounded-md px-3 py-1.5 text-xs">
                <span className="text-[#2E352D] hidden sm:inline">Sort by:</span>
                <select
                  aria-label="Sort products"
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

          {/* Direct Inline Search Bar with Clear Option */}
          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#173F32] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => updateQueryParam(e.target.value)}
                placeholder="Search by product name, category, pack size, SKU, or keyword..."
                aria-label="Search marketplace catalogue"
                className="w-full h-10 pl-9 pr-9 rounded-md bg-[#F8F6F1] border border-[#DDD5C5] text-xs sm:text-sm text-[#141914] placeholder:text-[#3B433A] focus:bg-white focus:border-[#173F32] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => updateQueryParam('')}
                  aria-label="Clear search query"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#2E352D] hover:text-[#141914] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            {searchQuery.trim() && (
              <button
                type="button"
                onClick={() => updateQueryParam('')}
                className="h-10 px-3 rounded-md border border-[#DDD5C5] bg-white hover:border-[#173F32] text-xs font-semibold text-[#141914] shrink-0 cursor-pointer"
              >
                Clear
              </button>
            )}
          </form>

          {/* Matching Category Shortcuts when Searching */}
          {matchedCategories.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EFEAE0]">
              <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B4C1A]">
                Matching Categories:
              </span>
              {matchedCategories.map((cat) => (
                <Link
                  key={cat.slug}
                  href={`/category/${cat.slug}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#EDF3EF] border border-[#CFE0D5] text-xs font-semibold text-[#173F32] hover:bg-[#173F32] hover:text-white transition-colors"
                >
                  <Tag className="w-3 h-3" />
                  <span>{cat.name}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Mobile Filter Drawer */}
        {mobileFiltersOpen && (
          <div className="lg:hidden bg-white rounded-xl border border-[#E2DACB] p-4 mb-4">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#EFEAE0]">
              <span className="text-xs font-bold text-[#141914]">Filters</span>
              <button
                type="button"
                onClick={() => setMobileFiltersOpen(false)}
                aria-label="Close filters"
                className="p-1 text-[#2E352D]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {sidebarContent}
          </div>
        )}

        <div className="flex items-start gap-5">
          {/* Desktop Left Filter Sidebar */}
          <aside className="hidden lg:block w-64 shrink-0 sticky top-32 bg-white rounded-xl border border-[#E2DACB] p-5">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#EFEAE0]">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[#173F32]" />
                <span className="text-sm font-bold text-[#141914]">Filters</span>
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-[11px] font-semibold text-[#173F32] hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
            {sidebarContent}
          </aside>

          {/* Product Grid */}
          <div className="flex-1 min-w-0">
            {catalogLoading && allProducts.length === 0 ? (
              <div
                aria-label="Loading catalog"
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
            ) : filteredProducts.length === 0 ? (
              <div className="bg-white rounded-xl border border-[#E2DACB] p-8 sm:p-10 text-center space-y-4">
                <div className="space-y-1.5">
                  <p className="text-base font-bold text-[#141914]">
                    {savedOnly
                      ? 'Your wishlist is currently empty'
                      : searchQuery.trim()
                      ? `No products found for "${searchQuery.trim()}"`
                      : 'No matching products found'}
                  </p>
                  <p className="text-xs text-[#2E352D] max-w-md mx-auto">
                    {savedOnly
                      ? 'Tap the heart icon on any product to save it here for quick access.'
                      : `Try another keyword or clear your filters to explore all ${allProducts.length} products across our ${activeCategories.length} categories.`}
                  </p>
                </div>

                {!savedOnly && (
                  <div className="space-y-3 pt-2">
                    {recentSearches.length > 0 && (
                      <div className="flex flex-wrap items-center justify-center gap-1.5">
                        <span className="text-[11px] font-semibold text-[#6B4C1A] inline-flex items-center gap-1 mr-1">
                          <Clock className="w-3 h-3" />
                          Recent:
                        </span>
                        {recentSearches.map((term) => (
                          <button
                            key={term}
                            type="button"
                            onClick={() => updateQueryParam(term)}
                            className="px-2.5 py-1 rounded-md bg-[#F8F6F1] border border-[#DDD5C5] text-xs font-medium text-[#141914] hover:border-[#173F32] cursor-pointer"
                          >
                            {term}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <span className="text-[11px] font-semibold text-[#6B4C1A] mr-1">
                        Try searching:
                      </span>
                      {POPULAR_SEARCH_TERMS.slice(0, 6).map((term) => (
                        <button
                          key={term}
                          type="button"
                          onClick={() => updateQueryParam(term)}
                          className="px-2.5 py-1 rounded-md bg-white border border-[#DDD5C5] text-xs font-medium text-[#173F32] hover:bg-[#EDF3EF] cursor-pointer"
                        >
                          {term}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-5 py-2.5 rounded-md bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-semibold cursor-pointer"
                >
                  {savedOnly ? 'Browse All Products' : 'Clear Search & Show All Products'}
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
                      Load More Products ({filteredProducts.length - displayedProducts.length} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
