'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Download,
  History,
  Package,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { ResilientImage } from '../ResilientImage';
import { useStore } from '../../context/StoreContext';
import {
  adjustAdminInventory,
  bulkImportInventoryCsv,
  downloadAdminCsvExport,
  fetchStockMovements,
  patchAdminInventory,
  releaseExpiredStockReservations,
} from '../../services/paymentGateway';
import { PaginationMeta, Product, StockMovementRecord } from '../../types/store';

interface AdminInventoryTabProps {
  adminToken: string;
}

type InventoryView = 'levels' | 'movements';

export function AdminInventoryTab({ adminToken }: AdminInventoryTabProps) {
  const { allProducts, updateProduct, refreshCatalog, showToast } = useStore();

  const [view, setView] = useState<InventoryView>('levels');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'low' | 'out' | 'draft'>('all');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [releasingHolds, setReleasingHolds] = useState(false);

  // Atomic stock adjustment modal state
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustDelta, setAdjustDelta] = useState<string>('10');
  const [adjustReason, setAdjustReason] = useState<string>('Supplier restock');
  const [adjustThreshold, setAdjustThreshold] = useState<string>('');
  const [adjustSubmitting, setAdjustSubmitting] = useState(false);

  // Stock movement history state
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [movementsMeta, setMovementsMeta] = useState<PaginationMeta>({
    page: 1,
    limit: 25,
    total: 0,
    totalPages: 1,
  });
  const [movementsLoading, setMovementsLoading] = useState(false);
  const [movementProductFilter, setMovementProductFilter] = useState('');

  // Bulk CSV stock import modal state
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState(
    'sku,delta,reason\nMKR-1121-5K,25,Fresh mill lot received',
  );
  const [importLoading, setImportLoading] = useState(false);
  const [importPreview, setImportPreview] = useState<{
    totalRows: number;
    validCount: number;
    errorCount: number;
    errors: Array<{ row: number; message: string }>;
    preview: Array<{
      row: number;
      productId: string;
      productName: string;
      sku: string;
      previousQty: number;
      delta: number;
      newQty: number;
      reason: string;
    }>;
  } | null>(null);

  const loadMovements = useCallback(
    async (page = 1, productId = movementProductFilter) => {
      setMovementsLoading(true);
      const res = await fetchStockMovements(adminToken, {
        page,
        limit: 25,
        productId: productId || undefined,
      });
      setMovementsLoading(false);
      if (res) {
        setMovements(res.movements);
        setMovementsMeta(res.pagination);
      }
    },
    [adminToken, movementProductFilter],
  );

  useEffect(() => {
    if (view === 'movements') {
      void loadMovements(1, movementProductFilter);
    }
  }, [view, movementProductFilter, loadMovements]);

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

  const openAdjustModal = (product: Product) => {
    setAdjustTarget(product);
    setAdjustDelta('10');
    setAdjustReason('Supplier restock');
    setAdjustThreshold(String(product.lowStockThreshold ?? 10));
  };

  const handleConfirmAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    const deltaNum = Number(adjustDelta);
    const trimmedReason = adjustReason.trim();
    if (!Number.isInteger(deltaNum) || deltaNum === 0) {
      showToast('Enter a non-zero whole number for stock adjustment (positive or negative).');
      return;
    }
    if (trimmedReason.length < 3) {
      showToast('Please provide a clear reason for this stock adjustment.');
      return;
    }

    const parsedThreshold = adjustThreshold.trim()
      ? Math.max(1, Number(adjustThreshold) || 10)
      : undefined;

    setAdjustSubmitting(true);
    const res = await adjustAdminInventory(adminToken, {
      productId: adjustTarget.id,
      variantId: adjustTarget.variants[0]?.id,
      sku: adjustTarget.variants[0]?.sku,
      delta: deltaNum,
      reason: trimmedReason,
      lowStockThreshold: parsedThreshold,
    });
    setAdjustSubmitting(false);

    if (!res.ok) {
      showToast(res.error);
      return;
    }

    const nextQty = res.newQty ?? Math.max(0, (adjustTarget.stockQuantity ?? 0) + deltaNum);
    const nextAvailability: Product['availability'] =
      nextQty === 0
        ? 'out_of_stock'
        : adjustTarget.availability === 'out_of_stock' && nextQty > 0
        ? 'in_stock'
        : adjustTarget.availability;

    updateProduct({
      ...adjustTarget,
      stockQuantity: nextQty,
      lowStockThreshold: res.lowStockThreshold,
      availability: nextAvailability,
      stockStatusLabel:
        nextAvailability === 'out_of_stock'
          ? 'Currently Out of Stock'
          : nextAvailability === 'in_stock'
          ? 'In Stock — Ready to Dispatch'
          : adjustTarget.stockStatusLabel,
    });

    showToast(
      `Adjusted ${adjustTarget.name} (${deltaNum > 0 ? `+${deltaNum}` : deltaNum}) → ${nextQty} units.${
        res.lowStockAlertSent ? ' Low-stock email alert sent.' : ''
      }`,
    );
    setAdjustTarget(null);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    const res = await downloadAdminCsvExport(adminToken, 'inventory');
    setExporting(false);
    if (res.ok) {
      showToast(`Downloaded ${res.filename}.`);
    } else {
      showToast(res.error);
    }
  };

  const handleReleaseExpired = async () => {
    setReleasingHolds(true);
    const res = await releaseExpiredStockReservations(adminToken);
    setReleasingHolds(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    if (res.releasedCount > 0) {
      await refreshCatalog();
      showToast(`Released ${res.releasedCount} expired payment stock reservation(s).`);
    } else {
      showToast('No expired payment stock reservations found.');
    }
  };

  const handleCsvFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
        setImportPreview(null);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleDryRunImport = async () => {
    if (!csvText.trim()) {
      showToast('Paste or upload a CSV file first.');
      return;
    }
    setImportLoading(true);
    const res = await bulkImportInventoryCsv(adminToken, csvText, true);
    setImportLoading(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    setImportPreview({
      totalRows: res.totalRows ?? 0,
      validCount: res.validCount ?? 0,
      errorCount: res.errorCount ?? 0,
      errors: res.errors || [],
      preview: res.preview || [],
    });
  };

  const handleCommitImport = async () => {
    setImportLoading(true);
    const res = await bulkImportInventoryCsv(adminToken, csvText, false);
    setImportLoading(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    await refreshCatalog();
    showToast(`Applied ${res.appliedCount ?? 0} stock adjustment(s) from CSV.`);
    setImportOpen(false);
    setImportPreview(null);
    if (view === 'movements') {
      void loadMovements(1);
    }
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

      {/* Sub-view Tabs & Operations Bar */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-[#F8F6F1] border border-[#DDD4C4] p-1">
          <button
            type="button"
            onClick={() => setView('levels')}
            className={`h-8 px-3.5 rounded-md text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
              view === 'levels'
                ? 'bg-[#173F32] text-white'
                : 'text-[#141914] hover:text-[#173F32]'
            }`}
          >
            <Package className="w-3.5 h-3.5" />
            <span>Stock Levels</span>
          </button>
          <button
            type="button"
            onClick={() => setView('movements')}
            className={`h-8 px-3.5 rounded-md text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
              view === 'movements'
                ? 'bg-[#173F32] text-white'
                : 'text-[#141914] hover:text-[#173F32]'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Movement History</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleReleaseExpired}
            disabled={releasingHolds}
            className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Clock className="w-3.5 h-3.5 text-[#173F32]" />
            <span>{releasingHolds ? 'Releasing...' : 'Release Expired Holds'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setImportPreview(null);
              setImportOpen(true);
            }}
            className="h-9 px-3 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-xs font-bold text-[#173F32] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Bulk CSV Update</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting}
            className="h-9 px-3.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5 text-[#F0D89B]" />
            <span>{exporting ? 'Exporting...' : 'Export Inventory CSV'}</span>
          </button>
        </div>
      </div>

      {view === 'levels' ? (
        <>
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
              <table className="w-full text-left border-collapse text-xs min-w-[880px]">
                <thead className="bg-[#FAF8F4] border-b border-[#DFD7C8] text-[#141914]">
                  <tr>
                    <th className="py-3 px-4 font-bold">Product &amp; Primary SKU</th>
                    <th className="py-3 px-3 font-bold">Status</th>
                    <th className="py-3 px-3 font-bold">Availability</th>
                    <th className="py-3 px-3 font-bold w-28">Stock Qty</th>
                    <th className="py-3 px-3 font-bold w-24">Alert At</th>
                    <th className="py-3 px-3 font-bold">State</th>
                    <th className="py-3 px-4 font-bold text-right">Adjust</th>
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

                        <td className="py-3 px-3 whitespace-nowrap">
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

                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openAdjustModal(product)}
                            className="h-8 px-2.5 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                            <span>Adjust +/-</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      ) : (
        /* Stock Movement History View */
        <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
          <div className="p-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#141914]">
                Audit Trail — Stock Movements ({movementsMeta.total})
              </h3>
              <p className="text-[11.5px] text-[#2E352D]">
                Every atomic adjustment, order deduction, cancellation restock, and CSV stock import.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={movementProductFilter}
                onChange={(e) => setMovementProductFilter(e.target.value)}
                className="h-9 px-3 rounded-lg bg-white border border-[#CFC6B4] text-xs font-semibold text-[#141914] max-w-[240px]"
              >
                <option value="">All Products</option>
                {allProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => loadMovements(movementsMeta.page, movementProductFilter)}
                disabled={movementsLoading}
                className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${movementsLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {movementsLoading ? (
            <div className="p-8 text-center text-xs text-[#2E352D]">Loading movement history...</div>
          ) : movements.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <History className="w-8 h-8 text-[#173F32] mx-auto" strokeWidth={1.5} />
              <p className="text-sm font-bold text-[#141914]">No stock movements recorded yet</p>
              <p className="text-xs text-[#2E352D]">
                Use &ldquo;Adjust +/-&rdquo; or &ldquo;Bulk CSV Update&rdquo; to log tracked inventory changes.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs min-w-[780px]">
                  <thead className="bg-[#FAF8F4] border-b border-[#DFD7C8] text-[#141914]">
                    <tr>
                      <th className="py-2.5 px-4 font-bold">Date / Time</th>
                      <th className="py-2.5 px-3 font-bold">Product / SKU</th>
                      <th className="py-2.5 px-3 font-bold text-right">Delta</th>
                      <th className="py-2.5 px-3 font-bold text-right">Before → After</th>
                      <th className="py-2.5 px-3 font-bold">Reason &amp; Reference</th>
                      <th className="py-2.5 px-4 font-bold">Actor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFEAE0]">
                    {movements.map((m) => {
                      const prod = allProducts.find((p) => p.id === m.productId);
                      return (
                        <tr key={m.id} className="hover:bg-[#FAF8F4]/60">
                          <td className="py-2.5 px-4 tabular-nums text-[#2E352D] whitespace-nowrap">
                            {new Date(m.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3">
                            <p className="font-bold text-[#141914]">{prod?.name || m.productId}</p>
                            {m.sku && <p className="text-[11px] font-mono text-[#2E352D]">{m.sku}</p>}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold tabular-nums">
                            <span
                              className={
                                m.delta > 0
                                  ? 'text-[#173F32]'
                                  : m.delta < 0
                                  ? 'text-[#8F2420]'
                                  : 'text-[#2E352D]'
                              }
                            >
                              {m.delta > 0 ? `+${m.delta}` : m.delta}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-[#141914]">
                            {m.previousQty ?? '—'} → <strong>{m.newQty ?? '—'}</strong>
                          </td>
                          <td className="py-2.5 px-3">
                            <p className="text-[#141914]">{m.reason}</p>
                            {m.referenceId && (
                              <p className="text-[11px] font-mono text-[#2E352D]">
                                Ref: {m.referenceId}
                              </p>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-[#2E352D] capitalize">{m.actorRole}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {movementsMeta.totalPages > 1 && (
                <div className="px-4 py-3 bg-[#FAF8F4] border-t border-[#DFD7C8] flex items-center justify-between text-xs">
                  <span className="text-[#2E352D] tabular-nums">
                    Page {movementsMeta.page} of {movementsMeta.totalPages} ({movementsMeta.total} total)
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={movementsMeta.page <= 1 || movementsLoading}
                      onClick={() => loadMovements(movementsMeta.page - 1)}
                      className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white font-bold text-[#141914] disabled:opacity-40 cursor-pointer"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={movementsMeta.page >= movementsMeta.totalPages || movementsLoading}
                      onClick={() => loadMovements(movementsMeta.page + 1)}
                      className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white font-bold text-[#141914] disabled:opacity-40 cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Atomic Stock Adjustment Modal */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmAdjustment}
            className="bg-white rounded-2xl border border-[#DFD7C8] max-w-md w-full overflow-hidden shadow-xl"
          >
            <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[#141914]">Atomic Stock Adjustment</h3>
                <p className="text-[11px] text-[#2E352D] truncate max-w-[300px]">
                  {adjustTarget.name} · Current qty: {adjustTarget.stockQuantity ?? 'Unset'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-bold text-[#141914] mb-1">
                  Quantity Delta (+ to add, - to deduct) *
                </label>
                <input
                  type="number"
                  step={1}
                  required
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm font-bold tabular-nums text-[#141914]"
                />
                <p className="text-[11px] text-[#2E352D] mt-1 tabular-nums">
                  Projected new quantity:{' '}
                  <strong>
                    {Math.max(0, (adjustTarget.stockQuantity ?? 0) + (Number(adjustDelta) || 0))}
                  </strong>
                </p>
              </div>

              <div>
                <label className="block font-bold text-[#141914] mb-1">
                  Adjustment Reason (logged in audit history) *
                </label>
                <input
                  type="text"
                  required
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder="e.g., Supplier restock, physical recount, damaged batch"
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                />
              </div>

              <div>
                <label className="block font-bold text-[#141914] mb-1">
                  Low-Stock Alert Threshold
                </label>
                <input
                  type="number"
                  min={1}
                  value={adjustThreshold}
                  onChange={(e) => setAdjustThreshold(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs tabular-nums text-[#141914]"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 bg-[#FAF8F4] border-t border-[#DFD7C8] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="h-9 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={adjustSubmitting}
                className="h-9 px-5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                {adjustSubmitting ? 'Applying...' : 'Apply Adjustment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Bulk CSV Stock Import Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#DFD7C8] max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[#141914]">Bulk Stock Update via CSV</h3>
                <p className="text-[11px] text-[#2E352D]">
                  Columns supported: <code className="font-mono">sku</code> (or{' '}
                  <code className="font-mono">product_id</code>),{' '}
                  <code className="font-mono">delta</code> (or{' '}
                  <code className="font-mono">stock_quantity</code>),{' '}
                  <code className="font-mono">reason</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-[#141914]">Upload CSV file or paste rows below</span>
                <label className="h-8 px-3 rounded-lg border border-[#173F32] text-[#173F32] font-bold inline-flex items-center gap-1.5 cursor-pointer hover:bg-[#EDF3EF]">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Choose .csv file</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvFileChange}
                    className="sr-only"
                  />
                </label>
              </div>

              <textarea
                rows={6}
                value={csvText}
                onChange={(e) => {
                  setCsvText(e.target.value);
                  setImportPreview(null);
                }}
                className="w-full p-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] font-mono text-[11.5px] text-[#141914]"
              />

              {importPreview && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3 p-3 rounded-lg bg-[#FAF8F4] border border-[#DFD7C8]">
                    <span className="font-bold text-[#141914]">
                      Rows parsed: {importPreview.totalRows}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#EDF3EF] text-[#173F32] font-bold">
                      Valid: {importPreview.validCount}
                    </span>
                    {importPreview.errorCount > 0 && (
                      <span className="px-2 py-0.5 rounded bg-red-100 text-red-900 font-bold">
                        Errors: {importPreview.errorCount}
                      </span>
                    )}
                  </div>

                  {importPreview.errors.length > 0 && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 space-y-1">
                      <p className="font-bold text-red-900">Validation Issues:</p>
                      {importPreview.errors.slice(0, 10).map((err, i) => (
                        <p key={i} className="text-red-800">
                          Row {err.row}: {err.message}
                        </p>
                      ))}
                    </div>
                  )}

                  {importPreview.preview.length > 0 && (
                    <div className="border border-[#DFD7C8] rounded-lg overflow-x-auto max-h-56">
                      <table className="w-full text-left border-collapse text-[11.5px]">
                        <thead className="bg-[#FAF8F4] border-b border-[#DFD7C8]">
                          <tr>
                            <th className="py-2 px-3 font-bold">Product</th>
                            <th className="py-2 px-2 font-bold">SKU</th>
                            <th className="py-2 px-2 font-bold text-right">Change</th>
                            <th className="py-2 px-3 font-bold text-right">New Qty</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EFEAE0]">
                          {importPreview.preview.map((row) => (
                            <tr key={`${row.row}-${row.productId}`}>
                              <td className="py-1.5 px-3 font-semibold text-[#141914]">
                                {row.productName}
                              </td>
                              <td className="py-1.5 px-2 font-mono text-[#2E352D]">{row.sku}</td>
                              <td className="py-1.5 px-2 text-right font-bold tabular-nums">
                                {row.delta > 0 ? `+${row.delta}` : row.delta}
                              </td>
                              <td className="py-1.5 px-3 text-right tabular-nums">
                                {row.previousQty} → <strong>{row.newQty}</strong>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-[#FAF8F4] border-t border-[#DFD7C8] flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="h-9 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                disabled={importLoading}
                onClick={handleDryRunImport}
                className="h-9 px-4 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                {importLoading ? 'Validating...' : 'Validate CSV (Dry Run)'}
              </button>
              {importPreview && importPreview.validCount > 0 && (
                <button
                  type="button"
                  disabled={importLoading}
                  onClick={handleCommitImport}
                  className="h-9 px-5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                >
                  Apply {importPreview.validCount} Stock Change(s)
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
