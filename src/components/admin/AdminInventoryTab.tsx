'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Package, Search } from 'lucide-react';
import { ResilientImage } from '../ResilientImage';
import { useStore } from '../../context/StoreContext';
import { patchAdminInventory } from '../../services/paymentGateway';
import { Product } from '../../types/store';

interface AdminInventoryTabProps {
  adminToken: string;
}

export function AdminInventoryTab({ adminToken }: AdminInventoryTabProps) {
  const { allProducts, updateProduct, showToast } = useStore();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'low' | 'out' | 'draft'>('all');
  const [savedId, setSavedId] = useState<string | null>(null);

  const stats = useMemo(() => {
    let lowStock = 0;
    let outOfStock = 0;
    let drafts = 0;
    let archived = 0;
    for (const p of allProducts) {
      const threshold = p.lowStockThreshold ?? 10;
      const status = p.status || 'published';
      if (status === 'draft') drafts += 1;
      if (status === 'archived') archived += 1;
      if (p.availability === 'out_of_stock' || p.stockQuantity === 0) {
        outOfStock += 1;
      } else if (typeof p.stockQuantity === 'number' && p.stockQuantity <= threshold) {
        lowStock += 1;
      }
    }
    return {
      total: allProducts.length,
      lowStock,
      outOfStock,
      drafts,
      archived,
    };
  }, [allProducts]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allProducts.filter((p) => {
      const threshold = p.lowStockThreshold ?? 10;
      const status = p.status || 'published';
      const isOut = p.availability === 'out_of_stock' || p.stockQuantity === 0;
      const isLow = !isOut && typeof p.stockQuantity === 'number' && p.stockQuantity <= threshold;

      if (filter === 'low' && !isLow) return false;
      if (filter === 'out' && !isOut) return false;
      if (filter === 'draft' && status === 'published') return false;

      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.categoryName.toLowerCase().includes(q) ||
        p.variants.some((v) => v.sku.toLowerCase().includes(q))
      );
    });
  }, [allProducts, query, filter]);

  const handleQuickPatch = async (product: Product, patch: Partial<Product>) => {
    const nextAvailability = patch.availability ?? product.availability;
    const nextStockLabel =
      nextAvailability === 'in_stock'
        ? 'In Stock — Ready to Dispatch'
        : nextAvailability === 'out_of_stock'
        ? 'Currently Out of Stock'
        : 'Bulk Order & Wholesale Enquiry';

    const res = await patchAdminInventory(adminToken, product.id, {
      variantId: product.variants[0]?.id,
      stockQuantity: patch.stockQuantity,
      lowStockThreshold: patch.lowStockThreshold,
      availability: patch.availability,
      status: patch.status,
    });
    if (!res.ok) {
      showToast(res.error);
      return;
    }

    updateProduct({
      ...product,
      ...patch,
      stockStatusLabel: patch.availability ? nextStockLabel : product.stockStatusLabel,
    });
    setSavedId(product.id);
    setTimeout(() => setSavedId((cur) => (cur === product.id ? null : cur)), 1500);
    showToast(`Updated inventory settings for ${product.name}.`);
  };

  return (
    <div className="space-y-5">
      {/* Honest Inventory KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-4">
          <p className="text-xs font-bold text-[#2E352D]">Tracked Products</p>
          <p className="text-2xl font-bold text-[#141914] tabular-nums mt-1">{stats.total}</p>
          <p className="text-[11px] text-[#2E352D] mt-0.5">All statuses in catalog</p>
        </div>

        <div className="bg-white rounded-xl border border-[#DFD7C8] p-4">
          <p className="text-xs font-bold text-[#2E352D]">Low Stock Warnings</p>
          <p className="text-2xl font-bold text-[#8A5A12] tabular-nums mt-1">{stats.lowStock}</p>
          <p className="text-[11px] text-[#2E352D] mt-0.5">At or below threshold</p>
        </div>

        <div className="bg-white rounded-xl border border-[#DFD7C8] p-4">
          <p className="text-xs font-bold text-[#2E352D]">Out of Stock</p>
          <p className="text-2xl font-bold text-[#8F2420] tabular-nums mt-1">{stats.outOfStock}</p>
          <p className="text-[11px] text-[#2E352D] mt-0.5">Unavailable for direct buy</p>
        </div>

        <div className="bg-white rounded-xl border border-[#DFD7C8] p-4">
          <p className="text-xs font-bold text-[#2E352D]">Drafts &amp; Archived</p>
          <p className="text-2xl font-bold text-[#173F32] tabular-nums mt-1">
            {stats.drafts + stats.archived}
          </p>
          <p className="text-[11px] text-[#2E352D] mt-0.5">
            {stats.drafts} draft · {stats.archived} archived
          </p>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by product name, category, or SKU..."
            className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `All (${stats.total})` },
              { id: 'low', label: `Low Stock (${stats.lowStock})` },
              { id: 'out', label: `Out of Stock (${stats.outOfStock})` },
              { id: 'draft', label: `Draft/Archived (${stats.drafts + stats.archived})` },
            ] as const
          ).map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilter(btn.id)}
              className={`h-8 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                filter === btn.id
                  ? 'bg-[#173F32] text-white'
                  : 'bg-[#F8F6F1] border border-[#DDD4C4] text-[#141914] hover:border-[#173F32]'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {/* Inventory Table */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-x-auto">
        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Package className="w-9 h-9 text-[#173F32] mx-auto" strokeWidth={1.5} />
            <p className="text-sm font-bold text-[#141914]">No matching inventory items</p>
            <p className="text-xs text-[#2E352D]">
              Adjust your filter or set numeric stock counts on products to activate low-stock alerts.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs min-w-[780px]">
            <thead className="bg-[#FAF8F4] border-b border-[#DFD7C8] text-[#141914]">
              <tr>
                <th className="py-3 px-4 font-bold">Product &amp; Primary SKU</th>
                <th className="py-3 px-3 font-bold">Status</th>
                <th className="py-3 px-3 font-bold">Availability</th>
                <th className="py-3 px-3 font-bold w-28">Stock Qty</th>
                <th className="py-3 px-3 font-bold w-28">Alert At</th>
                <th className="py-3 px-4 font-bold text-right">State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEAE0]">
              {filtered.map((product) => {
                const threshold = product.lowStockThreshold ?? 10;
                const status = product.status || 'published';
                const isOut = product.availability === 'out_of_stock' || product.stockQuantity === 0;
                const isLow =
                  !isOut &&
                  typeof product.stockQuantity === 'number' &&
                  product.stockQuantity <= threshold;

                return (
                  <tr key={product.id} className="hover:bg-[#FAF8F4]/60">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-lg overflow-hidden bg-[#F3EFE6] border border-[#DDD4C4] shrink-0">
                          <ResilientImage
                            src={product.images[0]?.src || ''}
                            alt={product.name}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-[#141914] truncate max-w-[260px]">
                            {product.name}
                          </p>
                          <p className="text-[11px] text-[#2E352D]">
                            {product.categoryName} · {product.variants[0]?.sku || 'N/A'} ·{' '}
                            {product.variants.length} packs
                          </p>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-3">
                      <select
                        value={status}
                        onChange={(e) =>
                          handleQuickPatch(product, {
                            status: e.target.value as Product['status'],
                          })
                        }
                        className="h-8 px-2 rounded-md bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                      >
                        <option value="published">Published</option>
                        <option value="draft">Draft</option>
                        <option value="archived">Archived</option>
                      </select>
                    </td>

                    <td className="py-3 px-3">
                      <select
                        value={product.availability}
                        onChange={(e) =>
                          handleQuickPatch(product, {
                            availability: e.target.value as Product['availability'],
                          })
                        }
                        className="h-8 px-2 rounded-md bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                      >
                        <option value="in_stock">In Stock</option>
                        <option value="bulk_enquiry">Bulk Enquiry</option>
                        <option value="out_of_stock">Out of Stock</option>
                      </select>
                    </td>

                    <td className="py-3 px-3">
                      <input
                        type="number"
                        min={0}
                        value={product.stockQuantity ?? ''}
                        placeholder="Open"
                        onChange={(e) => {
                          const raw = e.target.value;
                          const nextQty = raw === '' ? undefined : Math.max(0, Number(raw));
                          handleQuickPatch(product, {
                            stockQuantity: nextQty,
                            availability:
                              nextQty === 0
                                ? 'out_of_stock'
                                : product.availability === 'out_of_stock' && (nextQty ?? 1) > 0
                                ? 'in_stock'
                                : product.availability,
                          });
                        }}
                        className="w-24 h-8 px-2 rounded-md bg-white border border-[#CFC6B4] text-xs tabular-nums font-semibold text-[#141914]"
                      />
                    </td>

                    <td className="py-3 px-3">
                      <input
                        type="number"
                        min={1}
                        value={threshold}
                        onChange={(e) =>
                          handleQuickPatch(product, {
                            lowStockThreshold: Math.max(1, Number(e.target.value) || 10),
                          })
                        }
                        className="w-20 h-8 px-2 rounded-md bg-white border border-[#CFC6B4] text-xs tabular-nums text-[#141914]"
                      />
                    </td>

                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {savedId === product.id ? (
                        <span className="inline-flex items-center gap-1 text-[#173F32] font-bold">
                          <Check className="w-3.5 h-3.5" />
                          Saved
                        </span>
                      ) : isOut ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-100 text-red-900 font-bold text-[11px]">
                          Out of Stock
                        </span>
                      ) : isLow ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#FAF2E1] text-[#6E4F1E] font-bold text-[11px]">
                          <AlertTriangle className="w-3 h-3" />
                          Low Stock
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EDF3EF] text-[#173F32] font-bold text-[11px]">
                          Healthy
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
