'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Calendar,
  Download,
  IndianRupee,
  Package,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
  TrendingUp,
  Users,
} from 'lucide-react';
import { formatCurrencyMinorUnits, normalizeCurrencyCode } from '../../config/currency';
import { useStore } from '../../context/StoreContext';
import { downloadAdminCsvExport, fetchAdminAnalytics } from '../../services/paymentGateway';
import type { AdminAnalyticsPayload } from '../../types/store';

interface AdminAnalyticsTabProps {
  adminToken: string;
  onJumpToInventory?: () => void;
}

type DatePreset = 'today' | '7d' | '30d' | '90d' | 'custom';

function computePresetRange(preset: Exclude<DatePreset, 'custom'>): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString();
  if (preset === 'today') {
    const istNow = new Date(now.getTime() + 330 * 60 * 1000);
    const yyyy = istNow.getUTCFullYear();
    const mm = String(istNow.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(istNow.getUTCDate()).padStart(2, '0');
    const istMidnight = new Date(`${yyyy}-${mm}-${dd}T00:00:00+05:30`);
    return { from: istMidnight.toISOString(), to };
  }
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  return { from, to };
}

function calcDeltaPercent(current: number, previous: number): number | null {
  if (previous === 0) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function AdminAnalyticsTab({ adminToken, onJumpToInventory }: AdminAnalyticsTabProps) {
  const { formatPrice, showToast } = useStore();

  const [preset, setPreset] = useState<DatePreset>('30d');
  const [granularity, setGranularity] = useState<'day' | 'week' | 'month'>('day');
  const [customFrom, setCustomFrom] = useState(() =>
    new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10),
  );
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));

  const [data, setData] = useState<AdminAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [hoveredBucket, setHoveredBucket] = useState<number | null>(null);

  const activeRange = useMemo(() => {
    if (preset === 'custom') {
      const fromDate = new Date(`${customFrom}T00:00:00+05:30`);
      const toDate = new Date(`${customTo}T23:59:59+05:30`);
      return {
        from: Number.isNaN(fromDate.getTime()) ? computePresetRange('30d').from : fromDate.toISOString(),
        to: Number.isNaN(toDate.getTime()) ? new Date().toISOString() : toDate.toISOString(),
      };
    }
    return computePresetRange(preset);
  }, [preset, customFrom, customTo]);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchAdminAnalytics(adminToken, {
      from: activeRange.from,
      to: activeRange.to,
      granularity,
    });
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setData(res.analytics);
  }, [adminToken, activeRange, granularity]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const handleExportRevenueCsv = async () => {
    setExporting(true);
    const res = await downloadAdminCsvExport(adminToken, 'revenue', {
      from: activeRange.from,
      to: activeRange.to,
      granularity,
    });
    setExporting(false);
    if (!res.ok) {
      showToast(res.error);
    } else {
      showToast(`Downloaded ${res.filename}`);
    }
  };

  const maxSeriesRevenue = useMemo(() => {
    if (!data?.series?.length) return 1;
    return Math.max(1, ...data.series.map((s) => Number(s.revenue_inr) || 0));
  }, [data]);

  const maxCategoryRevenue = useMemo(() => {
    if (!data?.byCategory?.length) return 1;
    return Math.max(1, ...data.byCategory.map((c) => Number(c.revenue_inr) || 0));
  }, [data]);

  const kpis = data?.kpis;
  const prev = data?.previousKpis;

  const kpiCards = useMemo(() => {
    if (!kpis || !prev) return [];
    const totalPayRev = kpis.codRevenueINR + kpis.prepaidRevenueINR;
    const prepaidShare =
      totalPayRev > 0 ? Math.round((kpis.prepaidRevenueINR / totalPayRev) * 100) : 0;
    return [
      {
        label: 'Verified Revenue',
        value: formatPrice(kpis.revenueINR),
        sub: 'Paid online + COD delivered',
        delta: calcDeltaPercent(kpis.revenueINR, prev.revenueINR),
        icon: IndianRupee,
      },
      {
        label: 'Qualified Orders',
        value: String(kpis.ordersCount),
        sub: `${kpis.prepaidOrders} prepaid · ${kpis.codOrders} COD`,
        delta: calcDeltaPercent(kpis.ordersCount, prev.ordersCount),
        icon: ShoppingBag,
      },
      {
        label: 'Average Order Value',
        value: formatPrice(kpis.aovINR),
        sub: 'Across qualified orders',
        delta: calcDeltaPercent(kpis.aovINR, prev.aovINR),
        icon: TrendingUp,
      },
      {
        label: 'New Customers',
        value: String(kpis.newCustomers),
        sub: 'Registered accounts in period',
        delta: calcDeltaPercent(kpis.newCustomers, prev.newCustomers),
        icon: Users,
      },
      {
        label: 'Refunds',
        value: formatPrice(kpis.refundsINR),
        sub: `${kpis.refundsCount} refunded ${kpis.refundsCount === 1 ? 'order' : 'orders'}`,
        delta: calcDeltaPercent(kpis.refundsINR, prev.refundsINR),
        invertDelta: true,
        icon: RotateCcw,
      },
      {
        label: 'Prepaid vs COD Split',
        value: `${prepaidShare}% / ${100 - prepaidShare}%`,
        sub: `${formatPrice(kpis.prepaidRevenueINR)} prepaid · ${formatPrice(kpis.codRevenueINR)} COD`,
        delta: null,
        icon: BarChart3,
      },
    ];
  }, [kpis, prev, formatPrice]);

  return (
    <div className="space-y-6">
      {/* Date Range, Granularity & Export Toolbar */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'today', label: 'Today' },
              { id: '7d', label: '7D' },
              { id: '30d', label: '30D' },
              { id: '90d', label: '90D' },
              { id: 'custom', label: 'Custom' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`h-9 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                preset === p.id
                  ? 'bg-[#173F32] text-white'
                  : 'bg-[#F8F6F1] border border-[#DDD4C4] text-[#141914] hover:border-[#173F32]'
              }`}
            >
              {p.label}
            </button>
          ))}

          {preset === 'custom' && (
            <div className="flex flex-wrap items-center gap-1.5 ml-1">
              <Calendar className="w-3.5 h-3.5 text-[#2E352D]" />
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                aria-label="Start date"
                className="h-9 px-2.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-xs text-[#141914]"
              />
              <span className="text-xs text-[#2E352D]">to</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                aria-label="End date"
                className="h-9 px-2.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-xs text-[#141914]"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#DDD4C4] bg-[#F8F6F1] p-0.5">
            {(['day', 'week', 'month'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`h-8 px-2.5 rounded-md text-xs font-bold capitalize cursor-pointer ${
                  granularity === g ? 'bg-white text-[#173F32] shadow-xs' : 'text-[#2E352D]'
                }`}
              >
                {g}
              </button>
            ))}
          </div>

          <span className="text-[11px] font-semibold text-[#2E352D] px-2 py-1 rounded bg-[#FAF8F4] border border-[#E6E0D4]">
            IST (Asia/Kolkata)
          </span>

          <button
            type="button"
            onClick={loadAnalytics}
            disabled={loading}
            className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleExportRevenueCsv}
            disabled={exporting}
            className="h-9 px-3.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[#F0D89B]" />
            <span>{exporting ? 'Exporting...' : 'Export Revenue CSV'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-semibold text-red-900">
          {error}
        </div>
      )}

      {/* KPI Cards */}
      {loading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-28 rounded-xl border border-[#DFD7C8] bg-white animate-pulse p-5"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {kpiCards.map((card) => {
            const Icon = card.icon;
            const isPositive =
              card.delta !== null && (card.invertDelta ? card.delta <= 0 : card.delta >= 0);
            return (
              <div
                key={card.label}
                className="bg-white rounded-xl border border-[#DFD7C8] p-5 flex flex-col justify-between"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-bold text-[#2E352D]">{card.label}</span>
                  <div className="w-8 h-8 rounded-lg bg-[#EDF3EF] text-[#173F32] flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4" />
                  </div>
                </div>
                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <span className="text-2xl font-bold text-[#141914] tabular-nums">
                    {card.value}
                  </span>
                  {card.delta !== null && (
                    <span
                      className={`inline-flex items-center gap-0.5 text-[11px] font-bold tabular-nums px-1.5 py-0.5 rounded ${
                        isPositive
                          ? 'bg-[#EDF3EF] text-[#173F32]'
                          : 'bg-red-50 text-[#8F2420]'
                      }`}
                    >
                      {card.delta >= 0 ? (
                        <ArrowUpRight className="w-3 h-3" />
                      ) : (
                        <ArrowDownRight className="w-3 h-3" />
                      )}
                      {Math.abs(card.delta)}%
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[#454D43] mt-1">{card.sub}</p>
              </div>
            );
          })}
        </div>
      )}

      {/* Revenue Over Time Chart + Category Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#141914]">Revenue Over Time</h3>
              <p className="text-[11px] text-[#2E352D]">
                Qualified revenue bucketed by {granularity} in Asia/Kolkata timezone
              </p>
            </div>
            {hoveredBucket !== null && data?.series[hoveredBucket] && (
              <div className="text-right text-xs bg-[#FAF8F4] border border-[#DDD4C4] rounded-lg px-2.5 py-1">
                <p className="font-bold text-[#173F32] tabular-nums">
                  {formatPrice(Number(data.series[hoveredBucket].revenue_inr) || 0)}
                </p>
                <p className="text-[10.5px] text-[#2E352D] tabular-nums">
                  {data.series[hoveredBucket].bucket_date} · {data.series[hoveredBucket].orders_count} orders
                </p>
              </div>
            )}
          </div>

          {!data?.series?.length ? (
            <div className="h-52 rounded-lg bg-[#FAF8F4] border border-dashed border-[#D8D0C0] flex flex-col items-center justify-center text-center p-6">
              <BarChart3 className="w-8 h-8 text-[#173F32]/60 mb-2" />
              <p className="text-xs font-bold text-[#141914]">No qualified revenue in this date range</p>
              <p className="text-[11px] text-[#2E352D] mt-0.5 max-w-xs">
                Paid online orders and delivered COD orders will plot here automatically. Cancelled and refunded orders are excluded.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <svg
                viewBox="0 0 560 210"
                className="w-full h-52 min-w-[360px]"
                role="img"
                aria-label="Revenue over time bar chart"
              >
                {/* Horizontal gridlines */}
                {[0.25, 0.5, 0.75, 1].map((ratio) => {
                  const y = 175 - ratio * 150;
                  return (
                    <line
                      key={ratio}
                      x1="0"
                      x2="560"
                      y1={y}
                      y2={y}
                      stroke="#EFEAE0"
                      strokeDasharray="3 3"
                    />
                  );
                })}
                {data.series.map((point, idx) => {
                  const count = data.series.length;
                  const slot = 560 / Math.max(1, count);
                  const barW = Math.max(8, Math.min(36, slot * 0.62));
                  const x = idx * slot + (slot - barW) / 2;
                  const val = Number(point.revenue_inr) || 0;
                  const h = Math.max(3, (val / maxSeriesRevenue) * 150);
                  const y = 175 - h;
                  const active = hoveredBucket === idx;
                  return (
                    <g
                      key={point.bucket_date}
                      onMouseEnter={() => setHoveredBucket(idx)}
                      onMouseLeave={() => setHoveredBucket(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={h}
                        rx="4"
                        fill={active ? '#B3842B' : '#173F32'}
                      />
                      {(count <= 10 || idx === 0 || idx === count - 1 || idx % Math.ceil(count / 6) === 0) && (
                        <text
                          x={x + barW / 2}
                          y="196"
                          textAnchor="middle"
                          fontSize="10"
                          fill="#454D43"
                        >
                          {point.bucket_date.slice(5)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>

        {/* Revenue by Category */}
        <div className="lg:col-span-5 bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#141914]">Revenue by Category</h3>
            <p className="text-[11px] text-[#2E352D]">Units sold &amp; verified sales per vertical</p>
          </div>

          {!data?.byCategory?.length ? (
            <div className="h-52 rounded-lg bg-[#FAF8F4] border border-dashed border-[#D8D0C0] flex items-center justify-center text-xs text-[#2E352D]">
              No category revenue recorded for this period.
            </div>
          ) : (
            <div className="space-y-3">
              {data.byCategory.map((cat) => {
                const rev = Number(cat.revenue_inr) || 0;
                const widthPct = Math.max(4, Math.round((rev / maxCategoryRevenue) * 100));
                return (
                  <div key={cat.category_slug} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-[#141914] truncate pr-2">
                        {cat.category_name}
                      </span>
                      <span className="font-bold text-[#173F32] tabular-nums shrink-0">
                        {formatPrice(rev)}{' '}
                        <span className="font-normal text-[#454D43]">({cat.units_sold} u)</span>
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[#EFEAE0] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#173F32]"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Row: Top 10 Products + Order Status / Payment Method + Low Stock */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Top 10 Products */}
        <div className="lg:col-span-7 bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#EFEAE0]">
            <h3 className="text-sm font-bold text-[#141914]">Top 10 Products by Revenue</h3>
          </div>
          {!data?.topProducts?.length ? (
            <div className="p-8 text-center text-xs text-[#2E352D]">
              No product sales recorded in this date range.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#FAF8F4] border-b border-[#EFEAE0] text-[#141914]">
                  <tr>
                    <th className="py-2.5 px-4 font-bold">Product</th>
                    <th className="py-2.5 px-3 font-bold text-center">Units</th>
                    <th className="py-2.5 px-4 font-bold text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFEAE0]">
                  {data.topProducts.map((item, idx) => (
                    <tr key={item.product_id || idx} className="hover:bg-[#FAF8F4]/60">
                      <td className="py-2.5 px-4 font-semibold text-[#141914]">
                        <span className="text-[#454D43] mr-2 tabular-nums">#{idx + 1}</span>
                        {item.product_name}
                      </td>
                      <td className="py-2.5 px-3 text-center tabular-nums text-[#2E352D]">
                        {item.units_sold}
                      </td>
                      <td className="py-2.5 px-4 text-right font-bold tabular-nums text-[#173F32]">
                        {formatPrice(Number(item.revenue_inr) || 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right column: Status Breakdown + Low-Stock Alerts */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-3">
            <h3 className="text-sm font-bold text-[#141914]">Orders by Status &amp; Payment</h3>
            {!data?.byStatus?.length ? (
              <p className="text-xs text-[#2E352D]">No orders placed in this period.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {data.byStatus.map((row) => (
                  <div
                    key={row.status}
                    className="rounded-lg bg-[#FAF8F4] border border-[#E6E0D4] px-3 py-2 flex items-center justify-between text-xs"
                  >
                    <span className="font-semibold capitalize text-[#141914]">{row.status}</span>
                    <span className="font-bold tabular-nums text-[#173F32]">{row.count}</span>
                  </div>
                ))}
              </div>
            )}

            {data?.byPaymentMethod && data.byPaymentMethod.length > 0 && (
              <div className="pt-2 border-t border-[#EFEAE0] space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#454D43]">
                  By Payment Provider
                </p>
                {data.byPaymentMethod.map((pm) => (
                  <div key={pm.method} className="flex items-center justify-between text-xs">
                    <span className="uppercase font-semibold text-[#141914]">{pm.method}</span>
                    <span className="tabular-nums text-[#2E352D]">
                      {pm.orders_count} orders ·{' '}
                      <strong className="text-[#173F32]">
                        {formatPrice(Number(pm.revenue_inr) || 0)}
                      </strong>
                    </span>
                  </div>
                ))}
              </div>
            )}

            {data?.byCurrency && data.byCurrency.length > 0 && (
              <div className="pt-2 border-t border-[#EFEAE0] space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#454D43]">
                  Verified Revenue by Currency (Refund-Netted)
                </p>
                {data.byCurrency.map((row) => {
                  const curr = normalizeCurrencyCode(row.currency, 'INR');
                  return (
                    <div key={row.currency} className="flex items-center justify-between text-xs">
                      <span className="font-bold text-[#141914]">
                        {curr}{' '}
                        <span className="font-normal text-[#454D43]">
                          ({row.orders_count} {row.orders_count === 1 ? 'order' : 'orders'})
                        </span>
                      </span>
                      <span className="tabular-nums text-[#2E352D]">
                        <strong className="text-[#173F32]">
                          {formatCurrencyMinorUnits(Number(row.gross_subunits) || 0, curr)}
                        </strong>
                        {curr !== 'INR' && (
                          <span className="text-[#454D43]">
                            {' '}
                            ({formatPrice(Number(row.revenue_inr) || 0)})
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#141914] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-[#8A5A12]" />
                <span>Low-Stock Alerts ({data?.lowStock?.length || 0})</span>
              </h3>
              {onJumpToInventory && (
                <button
                  type="button"
                  onClick={onJumpToInventory}
                  className="text-xs font-bold text-[#173F32] hover:underline cursor-pointer"
                >
                  Open Inventory →
                </button>
              )}
            </div>

            {!data?.lowStock?.length ? (
              <div className="flex items-center gap-2 text-xs text-[#2E352D]">
                <Package className="w-4 h-4 text-[#173F32]" />
                <span>All tracked products are above their low-stock alert threshold.</span>
              </div>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {data.lowStock.map((item) => (
                  <div
                    key={item.product_id}
                    className="rounded-lg border border-[#E8DEC8] bg-[#FAF8F4] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-[#141914] truncate">{item.name}</p>
                      <p className="text-[11px] text-[#454D43]">
                        Threshold: {item.low_stock_threshold}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded font-bold tabular-nums shrink-0 text-[11px] ${
                        item.stock_quantity === 0 || item.availability === 'out_of_stock'
                          ? 'bg-red-100 text-red-900'
                          : 'bg-[#FAF2E1] text-[#6E4F1E]'
                      }`}
                    >
                      {item.stock_quantity} left
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
