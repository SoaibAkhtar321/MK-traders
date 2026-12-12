'use client';

import React, { useMemo, useState } from 'react';
import { AlertTriangle, Package, Pencil, Plus, Search, Star, Trash2, X } from 'lucide-react';
import { ResilientImage } from '../ResilientImage';
import type { CategoryInfo, Product } from '../../types/store';

export interface SimpleProductListProps {
  products: Product[];
  categories: CategoryInfo[];
  formatPrice: (inr: number) => string;
  onAddProduct: () => void;
  onEditProduct: (product: Product) => void;
  onDeleteProduct: (product: Product) => Promise<void>;
}

function getAvailabilityBadge(availability: Product['availability']) {
  if (availability === 'out_of_stock') {
    return {
      label: 'Out of Stock',
      className: 'bg-red-100 text-red-900',
    };
  }
  if (availability === 'bulk_enquiry') {
    return {
      label: 'Made to Order',
      className: 'bg-[#FAF2E1] text-[#6E4F1E]',
    };
  }
  return {
    label: 'In Stock',
    className: 'bg-[#EDF3EF] text-[#173F32]',
  };
}

function getStatusBadge(status: Product['status']) {
  if (status === 'draft') {
    return {
      label: 'Draft',
      className: 'bg-[#EFE8D8] text-[#5A4216]',
    };
  }
  if (status === 'archived') {
    return {
      label: 'Archived',
      className: 'bg-neutral-200 text-neutral-700',
    };
  }
  return {
    label: 'Published',
    className: 'bg-[#173F32] text-[#F0D89B]',
  };
}

export const SimpleProductList: React.FC<SimpleProductListProps> = ({
  products,
  categories,
  formatPrice,
  onAddProduct,
  onEditProduct,
  onDeleteProduct,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [pendingDelete, setPendingDelete] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((product) => {
      if (categoryFilter !== 'all' && product.category !== categoryFilter) {
        return false;
      }
      const productStatus = product.status || 'published';
      if (statusFilter !== 'all' && productStatus !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        product.name.toLowerCase().includes(q) ||
        (product.categoryName || '').toLowerCase().includes(q)
      );
    });
  }, [products, searchQuery, categoryFilter, statusFilter]);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await onDeleteProduct(pendingDelete);
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const getPrimaryImageSrc = (product: Product): string => {
    const primary = product.images?.find((img) => img.isPrimary) || product.images?.[0];
    return primary?.src || '';
  };

  const getPriceAndUnit = (product: Product): { priceText: string; unitText: string } => {
    const firstVar = product.variants?.[0];
    if (!firstVar) {
      return { priceText: '—', unitText: '' };
    }
    const unitText = firstVar.sellingUnit || firstVar.label || '';
    return {
      priceText: formatPrice(firstVar.priceINR),
      unitText,
    };
  };

  return (
    <div className="space-y-5">
      {/* Clean Header & Primary Action */}
      <div className="bg-white rounded-2xl border border-[#DFD7C8] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#141914]">Your Products</h2>
            <p className="text-xs text-[#454D43] mt-0.5">
              Showing {filteredProducts.length} of {products.length}{' '}
              {products.length === 1 ? 'product' : 'products'}
            </p>
          </div>
          <button
            type="button"
            onClick={onAddProduct}
            className="h-11 px-5 rounded-xl bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer shadow-sm"
          >
            <Plus className="w-4 h-4 text-[#F0D89B]" />
            <span>Add New Product</span>
          </button>
        </div>

        {/* Simple Search + Category + Status Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-6 relative">
            <Search className="w-4 h-4 text-[#454D43] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by product name..."
              aria-label="Search products"
              className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#FAF8F4] border border-[#D4CBB9] text-sm text-[#141914] placeholder:text-[#5A6357] focus:bg-white focus:border-[#173F32] focus:outline-none"
            />
          </div>

          <div className="sm:col-span-3">
            <select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl bg-[#FAF8F4] border border-[#D4CBB9] text-sm font-medium text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none cursor-pointer"
            >
              <option value="all">All Categories</option>
              {categories.map((cat) => (
                <option key={cat.slug} value={cat.slug}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'published' | 'draft')}
              className="w-full h-11 px-3.5 rounded-xl bg-[#FAF8F4] border border-[#D4CBB9] text-sm font-medium text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none cursor-pointer"
            >
              <option value="all">All Statuses</option>
              <option value="published">Published</option>
              <option value="draft">Draft</option>
            </select>
          </div>
        </div>
      </div>

      {/* Empty State */}
      {filteredProducts.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#DFD7C8] p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-full bg-[#FAF8F4] border border-[#DFD7C8] flex items-center justify-center mx-auto text-[#173F32]">
            <Package className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-[#141914]">No products found</h3>
          <p className="text-sm text-[#454D43] max-w-md mx-auto">
            {searchQuery || categoryFilter !== 'all' || statusFilter !== 'all'
              ? 'Try clearing your search or filters to see all products.'
              : 'Click "Add New Product" to list your first item in the store.'}
          </p>
          {(searchQuery || categoryFilter !== 'all' || statusFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setCategoryFilter('all');
                setStatusFilter('all');
              }}
              className="h-10 px-4 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-bold hover:bg-[#EDF3EF] cursor-pointer"
            >
              Clear Filters
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Desktop Table View */}
          <div className="hidden md:block bg-white rounded-2xl border border-[#DFD7C8] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF8F4] border-b border-[#DFD7C8] text-xs font-bold text-[#2E352D] uppercase tracking-wider">
                    <th className="py-3.5 px-5">Product</th>
                    <th className="py-3.5 px-4">Category</th>
                    <th className="py-3.5 px-4">Price &amp; Unit</th>
                    <th className="py-3.5 px-4">Availability</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFEAE0]">
                  {filteredProducts.map((product) => {
                    const availabilityBadge = getAvailabilityBadge(product.availability);
                    const statusBadge = getStatusBadge(product.status);
                    const { priceText, unitText } = getPriceAndUnit(product);
                    const isFeatured = Boolean(product.bestseller || product.isPopular);

                    return (
                      <tr key={product.id} className="hover:bg-[#FAF8F4]/70 transition-colors">
                        <td className="py-3.5 px-5">
                          <div className="flex items-center gap-3.5 min-w-[220px]">
                            <div className="w-14 h-14 rounded-xl overflow-hidden bg-[#F3EFE6] border border-[#DDD4C4] shrink-0">
                              <ResilientImage
                                src={getPrimaryImageSrc(product)}
                                alt={product.name}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-[#141914] line-clamp-1">
                                {product.name}
                              </p>
                              {isFeatured && (
                                <span className="inline-flex items-center gap-1 mt-1 text-[11px] font-semibold text-[#7A591E]">
                                  <Star className="w-3 h-3 fill-[#C4A46A] text-[#C4A46A]" />
                                  Featured
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-sm text-[#2E352D] whitespace-nowrap">
                          {product.categoryName}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <p className="text-sm font-bold text-[#173F32] tabular-nums">
                            {priceText}
                          </p>
                          {unitText && (
                            <p className="text-xs text-[#454D43]">per {unitText}</p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`inline-block px-2.5 py-1 rounded-lg text-xs font-bold ${availabilityBadge.className}`}
                          >
                            {availabilityBadge.label}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`inline-block px-2.5 py-1 rounded-lg text-xs font-bold ${statusBadge.className}`}
                          >
                            {statusBadge.label}
                          </span>
                        </td>
                        <td className="py-3.5 px-5 whitespace-nowrap">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => onEditProduct(product)}
                              className="h-9 px-3.5 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDelete(product)}
                              className="h-9 px-3.5 rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden space-y-3">
            {filteredProducts.map((product) => {
              const availabilityBadge = getAvailabilityBadge(product.availability);
              const statusBadge = getStatusBadge(product.status);
              const { priceText, unitText } = getPriceAndUnit(product);
              const isFeatured = Boolean(product.bestseller || product.isPopular);

              return (
                <div
                  key={product.id}
                  className="bg-white rounded-2xl border border-[#DFD7C8] p-4 space-y-3.5"
                >
                  <div className="flex items-start gap-3.5">
                    <div className="w-16 h-16 rounded-xl overflow-hidden bg-[#F3EFE6] border border-[#DDD4C4] shrink-0">
                      <ResilientImage
                        src={getPrimaryImageSrc(product)}
                        alt={product.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-[#141914] leading-snug">
                        {product.name}
                      </p>
                      <p className="text-xs text-[#454D43] mt-0.5">{product.categoryName}</p>
                      <p className="text-sm font-bold text-[#173F32] tabular-nums mt-1">
                        {priceText}
                        {unitText ? (
                          <span className="text-xs font-normal text-[#454D43]"> / {unitText}</span>
                        ) : null}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold ${statusBadge.className}`}
                    >
                      {statusBadge.label}
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold ${availabilityBadge.className}`}
                    >
                      {availabilityBadge.label}
                    </span>
                    {isFeatured && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#FAF2E1] text-[#7A591E] text-xs font-bold">
                        <Star className="w-3 h-3 fill-[#C4A46A] text-[#C4A46A]" />
                        Featured
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => onEditProduct(product)}
                      className="h-10 rounded-xl border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(product)}
                      className="h-10 rounded-xl border border-red-300 bg-white hover:bg-red-50 text-red-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Permanent Delete Confirmation Modal */}
      {pendingDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-product-dialog-title"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-[#DFD7C8] max-w-md w-full overflow-hidden shadow-xl">
            <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-red-100 text-red-700 flex items-center justify-center">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <h3 id="delete-product-dialog-title" className="text-base font-bold text-[#141914]">
                  Delete Product?
                </h3>
              </div>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDelete(null)}
                aria-label="Close confirmation dialog"
                className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-2">
              <p className="text-sm text-[#141914]">
                Are you sure you want to delete{' '}
                <strong className="font-bold">{pendingDelete.name}</strong>?
              </p>
              <p className="text-xs text-[#454D43]">
                This permanently removes the product from your store and cannot be undone.
              </p>
            </div>

            <div className="px-5 py-4 bg-[#FAF8F4] border-t border-[#DFD7C8] flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDelete(null)}
                className="h-10 px-4 rounded-xl border border-[#CFC6B4] bg-white text-[#141914] text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="h-10 px-4 rounded-xl bg-red-700 hover:bg-red-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deleting ? 'Deleting...' : 'Yes, Delete Product'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
