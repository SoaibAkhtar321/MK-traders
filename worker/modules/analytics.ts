import { buildCsvDocument, csvDownloadResponse } from '../lib/csv';
import { isProductionEnv } from '../lib/env';
import { jsonError, jsonResponse } from '../lib/http';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  inspectSupabaseError,
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin, type AdminPermission } from './auth';

type Granularity = 'day' | 'week' | 'month';

export interface AnalyticsKpis {
  revenueINR: number;
  ordersCount: number;
  aovINR: number;
  newCustomers: number;
  refundsCount: number;
  refundsINR: number;
  codOrders: number;
  codRevenueINR: number;
  prepaidOrders: number;
  prepaidRevenueINR: number;
}

export interface AdminAnalyticsPayload {
  timezone: 'Asia/Kolkata';
  granularity: Granularity;
  from: string;
  to: string;
  source: 'supabase' | 'worker-memory';
  kpis: AnalyticsKpis;
  previousKpis: {
    revenueINR: number;
    ordersCount: number;
    aovINR: number;
    newCustomers: number;
    refundsINR: number;
  };
  series: Array<{ bucket_date: string; revenue_inr: number; orders_count: number }>;
  byCategory: Array<{
    category_slug: string;
    category_name: string;
    revenue_inr: number;
    units_sold: number;
  }>;
  topProducts: Array<{
    product_id: string;
    product_name: string;
    revenue_inr: number;
    units_sold: number;
  }>;
  byStatus: Array<{ status: string; count: number; total_inr: number }>;
  byPaymentMethod: Array<{ method: string; orders_count: number; revenue_inr: number }>;
  byCurrency?: Array<{
    currency: string;
    orders_count: number;
    gross_subunits: number;
    refunded_subunits?: number;
    revenue_inr: number;
  }>;
  lowStock: Array<{
    product_id: string;
    name: string;
    category_slug: string;
    stock_quantity: number;
    low_stock_threshold: number;
    availability: string;
  }>;
}

function parseDateRange(url: URL): { from: Date; to: Date; granularity: Granularity } {
  const now = new Date();
  const rawGran = (url.searchParams.get('granularity') || 'day').toLowerCase();
  const granularity: Granularity =
    rawGran === 'week' || rawGran === 'month' ? rawGran : 'day';

  const rawTo = url.searchParams.get('to');
  const rawFrom = url.searchParams.get('from');

  let to = rawTo ? new Date(rawTo) : now;
  if (Number.isNaN(to.getTime())) to = now;

  let from = rawFrom ? new Date(rawFrom) : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
  if (Number.isNaN(from.getTime())) {
    from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
  }
  if (from.getTime() > to.getTime()) {
    const tmp = from;
    from = to;
    to = tmp;
  }

  return { from, to, granularity };
}

export function isQualifiedRevenueOrder(order: Record<string, unknown>): boolean {
  const fulfillment = String(order.fulfillmentStatus || 'pending');
  const payment = String(order.paymentStatus || 'pending');
  const provider = String(order.paymentProvider || order.paymentMethod || 'cod');
  if (fulfillment === 'cancelled' || payment === 'refunded') return false;
  return (
    payment === 'paid' ||
    payment === 'partially_refunded' ||
    (provider === 'cod' && fulfillment === 'delivered')
  );
}

export function getOrderNetRevenueINR(order: Record<string, unknown>): number {
  const total = Math.max(0, Number(order.totalINR) || 0);
  const refunded = Math.max(0, Number(order.refundedINR) || 0);
  return Math.max(0, total - refunded);
}

export function toIstBucketKey(isoDate: string, granularity: Granularity): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '1970-01-01';
  // Shift UTC timestamp by +05:30 for Asia/Kolkata bucketing
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');

  if (granularity === 'month') {
    return `${yyyy}-${mm}-01`;
  }
  if (granularity === 'week') {
    const dayOfWeek = ist.getUTCDay(); // 0=Sun..6=Sat -> start week on Monday
    const diffToMon = (dayOfWeek + 6) % 7;
    const monday = new Date(ist.getTime() - diffToMon * 86400_000);
    return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}

export function computeLocalAnalytics(
  from: Date,
  to: Date,
  granularity: Granularity,
): AdminAnalyticsPayload {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const spanMs = Math.max(86400_000, toMs - fromMs);
  const prevFromMs = fromMs - spanMs;

  const inRange: Record<string, unknown>[] = [];
  const inPrev: Record<string, unknown>[] = [];

  for (const order of runtimeState.orders) {
    const createdMs = new Date(String(order.createdAt || '')).getTime();
    if (Number.isNaN(createdMs)) continue;
    if (createdMs >= fromMs && createdMs <= toMs) inRange.push(order);
    else if (createdMs >= prevFromMs && createdMs < fromMs) inPrev.push(order);
  }

  let revenueINR = 0;
  let ordersCount = 0;
  let codOrders = 0;
  let codRevenueINR = 0;
  let prepaidOrders = 0;
  let prepaidRevenueINR = 0;
  let refundsCount = 0;
  let refundsINR = 0;

  const seriesMap = new Map<string, { revenue_inr: number; orders_count: number }>();
  const catMap = new Map<string, { category_name: string; revenue_inr: number; units_sold: number }>();
  const prodMap = new Map<string, { product_name: string; revenue_inr: number; units_sold: number }>();
  const statusMap = new Map<string, { count: number; total_inr: number }>();
  const payMap = new Map<string, { orders_count: number; revenue_inr: number }>();
  const currencyMap = new Map<
    string,
    { orders_count: number; gross_subunits: number; refunded_subunits: number; revenue_inr: number }
  >();

  for (const order of inRange) {
    const total = Number(order.totalINR) || 0;
    const refunded = Math.max(0, Number(order.refundedINR) || 0);
    const netTotal = getOrderNetRevenueINR(order);
    const fulfillment = String(order.fulfillmentStatus || 'pending');
    const payment = String(order.paymentStatus || 'pending');
    const provider = String(order.paymentProvider || order.paymentMethod || 'cod');

    const st = statusMap.get(fulfillment) || { count: 0, total_inr: 0 };
    st.count += 1;
    st.total_inr += total;
    statusMap.set(fulfillment, st);

    if (payment === 'refunded') {
      refundsCount += 1;
      refundsINR += Math.max(refunded, total);
    } else if (payment === 'partially_refunded' || refunded > 0) {
      refundsCount += 1;
      refundsINR += refunded;
    }

    if (!isQualifiedRevenueOrder(order)) continue;

    revenueINR += netTotal;
    ordersCount += 1;
    if (provider === 'cod') {
      codOrders += 1;
      codRevenueINR += netTotal;
    } else {
      prepaidOrders += 1;
      prepaidRevenueINR += netTotal;
    }

    const bucket = toIstBucketKey(String(order.createdAt || ''), granularity);
    const ser = seriesMap.get(bucket) || { revenue_inr: 0, orders_count: 0 };
    ser.revenue_inr += netTotal;
    ser.orders_count += 1;
    seriesMap.set(bucket, ser);

    const pm = payMap.get(provider) || { orders_count: 0, revenue_inr: 0 };
    pm.orders_count += 1;
    pm.revenue_inr += netTotal;
    payMap.set(provider, pm);

    const payCurrency = String(
      order.providerCurrency ||
        order.presentmentCurrency ||
        order.paymentCurrency ||
        order.currency ||
        'INR'
    ).toUpperCase();
    const rawSubunits =
      typeof order.providerAmountSubunits === 'number' && order.providerAmountSubunits > 0
        ? order.providerAmountSubunits
        : typeof order.presentmentAmountSubunits === 'number' && order.presentmentAmountSubunits > 0
        ? order.presentmentAmountSubunits
        : null;
    const grossSubunits = rawSubunits !== null ? Math.round(rawSubunits) : Math.round(total * 100);
    const refundRatio = total > 0 && refunded > 0 ? Math.min(1, refunded / total) : 0;
    const refundedSubunits =
      payment === 'refunded'
        ? grossSubunits
        : refundRatio > 0
        ? Math.round(grossSubunits * refundRatio)
        : 0;
    const netSubunits = Math.max(0, grossSubunits - refundedSubunits);
    const curr = currencyMap.get(payCurrency) || {
      orders_count: 0,
      gross_subunits: 0,
      refunded_subunits: 0,
      revenue_inr: 0,
    };
    curr.orders_count += 1;
    curr.gross_subunits += netSubunits;
    curr.refunded_subunits += refundedSubunits;
    curr.revenue_inr += netTotal;
    currencyMap.set(payCurrency, curr);

    const items = Array.isArray(order.items) ? (order.items as Record<string, unknown>[]) : [];
    for (const item of items) {
      const qty = Number(item.quantity) || 1;
      const lineTotal =
        Number(item.lineTotalINR) || (Number(item.unitPriceINR) || 0) * qty;
      const catName = String(item.categoryName || 'General');
      const catSlug = catName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const cm = catMap.get(catSlug) || { category_name: catName, revenue_inr: 0, units_sold: 0 };
      cm.revenue_inr += lineTotal;
      cm.units_sold += qty;
      catMap.set(catSlug, cm);

      const prodId = String(item.productId || item.sku || 'unknown');
      const prodName = String(item.productName || prodId);
      const pr = prodMap.get(prodId) || { product_name: prodName, revenue_inr: 0, units_sold: 0 };
      pr.revenue_inr += lineTotal;
      pr.units_sold += qty;
      prodMap.set(prodId, pr);
    }
  }

  let prevRevenueINR = 0;
  let prevOrdersCount = 0;
  let prevRefundsINR = 0;
  for (const order of inPrev) {
    const total = Number(order.totalINR) || 0;
    const refunded = Math.max(0, Number(order.refundedINR) || 0);
    const payment = String(order.paymentStatus || '');
    if (payment === 'refunded') prevRefundsINR += Math.max(refunded, total);
    else if (payment === 'partially_refunded' || refunded > 0) prevRefundsINR += refunded;
    if (!isQualifiedRevenueOrder(order)) continue;
    prevRevenueINR += getOrderNetRevenueINR(order);
    prevOrdersCount += 1;
  }

  const lowStock = runtimeState.products
    .filter((p) => {
      const threshold = Number(p.lowStockThreshold ?? 10);
      const qty = typeof p.stockQuantity === 'number' ? p.stockQuantity : null;
      return (
        String(p.availability || '') === 'out_of_stock' ||
        (qty !== null && qty <= threshold)
      );
    })
    .slice(0, 20)
    .map((p) => ({
      product_id: String(p.id || ''),
      name: String(p.name || ''),
      category_slug: String(p.category || ''),
      stock_quantity: Number(p.stockQuantity ?? 0),
      low_stock_threshold: Number(p.lowStockThreshold ?? 10),
      availability: String(p.availability || 'in_stock'),
    }));

  return {
    timezone: 'Asia/Kolkata',
    granularity,
    from: from.toISOString(),
    to: to.toISOString(),
    source: 'worker-memory',
    kpis: {
      revenueINR: Math.round(revenueINR * 100) / 100,
      ordersCount,
      aovINR: ordersCount > 0 ? Math.round((revenueINR / ordersCount) * 100) / 100 : 0,
      newCustomers: runtimeState.customerProfiles.size,
      refundsCount,
      refundsINR: Math.round(refundsINR * 100) / 100,
      codOrders,
      codRevenueINR: Math.round(codRevenueINR * 100) / 100,
      prepaidOrders,
      prepaidRevenueINR: Math.round(prepaidRevenueINR * 100) / 100,
    },
    previousKpis: {
      revenueINR: Math.round(prevRevenueINR * 100) / 100,
      ordersCount: prevOrdersCount,
      aovINR: prevOrdersCount > 0 ? Math.round((prevRevenueINR / prevOrdersCount) * 100) / 100 : 0,
      newCustomers: 0,
      refundsINR: Math.round(prevRefundsINR * 100) / 100,
    },
    series: Array.from(seriesMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([bucket_date, v]) => ({ bucket_date, ...v })),
    byCategory: Array.from(catMap.entries())
      .map(([category_slug, v]) => ({ category_slug, ...v }))
      .sort((a, b) => b.revenue_inr - a.revenue_inr),
    topProducts: Array.from(prodMap.entries())
      .map(([product_id, v]) => ({ product_id, ...v }))
      .sort((a, b) => b.revenue_inr - a.revenue_inr || b.units_sold - a.units_sold)
      .slice(0, 10),
    byStatus: Array.from(statusMap.entries())
      .map(([status, v]) => ({ status, ...v }))
      .sort((a, b) => b.count - a.count),
    byPaymentMethod: Array.from(payMap.entries())
      .map(([method, v]) => ({ method, ...v }))
      .sort((a, b) => b.revenue_inr - a.revenue_inr),
    byCurrency: Array.from(currencyMap.entries())
      .map(([currency, v]) => ({
        currency,
        orders_count: v.orders_count,
        gross_subunits: v.gross_subunits,
        refunded_subunits: v.refunded_subunits,
        revenue_inr: Math.round(v.revenue_inr * 100) / 100,
      }))
      .sort((a, b) => b.revenue_inr - a.revenue_inr),
    lowStock,
  };
}

type ComputeAnalyticsResult =
  | { ok: true; payload: AdminAnalyticsPayload }
  | { ok: false; status: number; code: string; message: string };

async function computeAnalytics(
  env: Env,
  from: Date,
  to: Date,
  granularity: Granularity,
): Promise<ComputeAnalyticsResult> {
  if (isSupabaseConfigured(env)) {
    const rpcRes = await supabaseAdminFetch(env, 'rpc/get_admin_analytics', {
      method: 'POST',
      body: JSON.stringify({
        p_from: from.toISOString(),
        p_to: to.toISOString(),
        p_granularity: granularity,
      }),
    });

    if (rpcRes && rpcRes.ok) {
      const data = (await rpcRes.json().catch(() => null)) as
        | (Omit<AdminAnalyticsPayload, 'source'> & { kpis?: AnalyticsKpis })
        | null;
      if (data && data.kpis) {
        return {
          ok: true,
          payload: {
            ...data,
            timezone: 'Asia/Kolkata',
            source: 'supabase',
          },
        };
      }
      console.error('[supabase:get_admin_analytics] unexpected RPC payload shape');
    } else {
      await inspectSupabaseError(
        'get_admin_analytics',
        rpcRes,
        'Analytics service is temporarily unavailable.',
      );
    }

    if (isProductionEnv(env)) {
      return {
        ok: false,
        status: 503,
        code: 'ANALYTICS_UNAVAILABLE',
        message: 'Live analytics database is temporarily unavailable. Please retry shortly.',
      };
    }
  } else if (isProductionEnv(env)) {
    return {
      ok: false,
      status: 503,
      code: 'ANALYTICS_UNAVAILABLE',
      message: 'Live analytics database is required in production.',
    };
  }

  return { ok: true, payload: computeLocalAnalytics(from, to, granularity) };
}

export async function handleAnalyticsRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. Revenue & Analytics Dashboard Endpoint (`dashboard:read`)
  if (pathname === '/api/admin/analytics' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { from, to, granularity } = parseDateRange(url);
    const result = await computeAnalytics(env, from, to, granularity);
    if (!result.ok) {
      return jsonError(result.message, result.status, result.code);
    }
    return jsonResponse({ ok: true, analytics: result.payload });
  }

  // 2. Permission-Gated, Audit-Logged Server CSV Exports
  if (pathname.startsWith('/api/admin/exports/') && request.method === 'GET') {
    const resource = pathname.slice('/api/admin/exports/'.length).trim().toLowerCase();
    const permissionByResource: Record<string, AdminPermission> = {
      orders: 'orders:manage',
      customers: 'customers:read',
      products: 'products:write',
      inventory: 'inventory:write',
      revenue: 'dashboard:read',
    };

    const requiredPermission = permissionByResource[resource];
    if (!requiredPermission) {
      return jsonError(
        'Unknown export resource. Supported: orders, customers, products, inventory, revenue.',
        404,
        'EXPORT_NOT_FOUND',
      );
    }

    const guard = await requireAdmin(request, env, requiredPermission);
    if (!guard.authorized) return guard.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'admin_csv_export',
      limit: 20,
      windowSeconds: 300,
      identifier: guard.actor.id || 'admin',
      identifierLimit: 20,
    });
    if (rateLimited) return rateLimited;

    const url = new URL(request.url);
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (resource === 'revenue') {
      const { from, to, granularity } = parseDateRange(url);
      const result = await computeAnalytics(env, from, to, granularity);
      if (!result.ok) {
        return jsonError(result.message, result.status, result.code);
      }
      const data = result.payload;
      const csv = buildCsvDocument(
        ['Date (IST)', 'Granularity', 'Qualified Orders', 'Revenue (INR)'],
        data.series.map((row) => [row.bucket_date, granularity, row.orders_count, row.revenue_inr]),
      );
      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: 'csv_exported',
        entityType: 'order',
        entityId: 'revenue_report',
        changes: { resource: 'revenue', from: from.toISOString(), to: to.toISOString(), granularity, rows: data.series.length },
      });
      return csvDownloadResponse(`mk-traders-revenue-${dateStamp}.csv`, csv);
    }

    if (resource === 'orders') {
      let rows: Record<string, unknown>[] = runtimeState.orders;
      if (isSupabaseConfigured(env)) {
        const res = await supabaseAdminFetch(
          env,
          'orders?select=order_number,created_at,customer_name,customer_email,customer_phone,fulfillment_status,payment_status,payment_provider,subtotal_inr,discount_inr,shipping_inr,tax_inr,total_inr,courier_name,tracking_number&order=created_at.desc&limit=2000',
          { method: 'GET' },
        );
        if (res && res.ok) {
          rows = (await res.json()) as Record<string, unknown>[];
        }
      }

      const csv = buildCsvDocument(
        [
          'Order Number',
          'Created At',
          'Customer Name',
          'Email',
          'Phone',
          'Fulfillment Status',
          'Payment Status',
          'Payment Provider',
          'Subtotal (INR)',
          'Discount (INR)',
          'Shipping (INR)',
          'Tax (INR)',
          'Total (INR)',
          'Courier',
          'Tracking Number',
        ],
        rows.map((r) => {
          const customer = (r.customer || {}) as Record<string, unknown>;
          return [
            r.order_number ?? r.orderNumber ?? '',
            r.created_at ?? r.createdAt ?? '',
            r.customer_name ?? customer.fullName ?? '',
            r.customer_email ?? customer.email ?? '',
            r.customer_phone ?? customer.phone ?? '',
            r.fulfillment_status ?? r.fulfillmentStatus ?? 'pending',
            r.payment_status ?? r.paymentStatus ?? 'pending',
            r.payment_provider ?? r.paymentProvider ?? '',
            r.subtotal_inr ?? r.subtotalINR ?? 0,
            r.discount_inr ?? r.discountINR ?? 0,
            r.shipping_inr ?? r.shippingINR ?? '',
            r.tax_inr ?? r.taxINR ?? 0,
            r.total_inr ?? r.totalINR ?? 0,
            r.courier_name ?? r.courierName ?? '',
            r.tracking_number ?? r.trackingNumber ?? '',
          ];
        }),
      );

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: 'csv_exported',
        entityType: 'order',
        entityId: 'orders_csv',
        changes: { resource: 'orders', rows: rows.length },
      });
      return csvDownloadResponse(`mk-traders-orders-${dateStamp}.csv`, csv);
    }

    if (resource === 'customers') {
      let rows: Record<string, unknown>[] = Array.from(runtimeState.customerProfiles.values());
      if (isSupabaseConfigured(env)) {
        const res = await supabaseAdminFetch(
          env,
          'profiles?select=id,full_name,email,phone,company_name,gstin,account_type,created_at&order=created_at.desc&limit=2000',
          { method: 'GET' },
        );
        if (res && res.ok) {
          rows = (await res.json()) as Record<string, unknown>[];
        }
      }

      const csv = buildCsvDocument(
        ['Customer ID', 'Full Name', 'Email', 'Phone', 'Company', 'GSTIN', 'Account Type', 'Created At'],
        rows.map((r) => [
          r.id ?? '',
          r.full_name ?? r.fullName ?? '',
          r.email ?? '',
          r.phone ?? '',
          r.company_name ?? r.companyName ?? '',
          r.gstin ?? '',
          r.account_type ?? r.accountType ?? 'retail',
          r.created_at ?? r.createdAt ?? '',
        ]),
      );

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: 'csv_exported',
        entityType: 'customer',
        entityId: 'customers_csv',
        changes: { resource: 'customers', rows: rows.length },
      });
      return csvDownloadResponse(`mk-traders-customers-${dateStamp}.csv`, csv);
    }

    if (resource === 'products') {
      let rows: Record<string, unknown>[] = runtimeState.products;
      if (isSupabaseConfigured(env)) {
        const res = await supabaseAdminFetch(
          env,
          'products?select=id,slug,name,category_slug,subcategory,status,availability,stock_quantity,low_stock_threshold,seo_title,seo_description,payload,updated_at&order=updated_at.desc&limit=2000',
          { method: 'GET' },
        );
        if (res && res.ok) {
          rows = (await res.json()) as Record<string, unknown>[];
        }
      }

      const csv = buildCsvDocument(
        [
          'ID',
          'Slug',
          'Name',
          'Category',
          'Subcategory',
          'Status',
          'Availability',
          'Primary SKU',
          'Primary Price (INR)',
          'Stock Qty',
          'Low Stock Threshold',
          'SEO Title',
          'SEO Description',
          'Updated At',
        ],
        rows.map((r) => {
          const payload = (r.payload || r) as Record<string, unknown>;
          const variants = Array.isArray(payload.variants)
            ? (payload.variants as Record<string, unknown>[])
            : [];
          const primary = variants[0] || {};
          return [
            r.id ?? payload.id ?? '',
            r.slug ?? payload.slug ?? '',
            r.name ?? payload.name ?? '',
            r.category_slug ?? payload.category ?? '',
            r.subcategory ?? payload.subcategory ?? '',
            r.status ?? payload.status ?? 'published',
            r.availability ?? payload.availability ?? 'in_stock',
            primary.sku ?? '',
            primary.priceINR ?? '',
            r.stock_quantity ?? payload.stockQuantity ?? '',
            r.low_stock_threshold ?? payload.lowStockThreshold ?? 10,
            r.seo_title ?? payload.seoTitle ?? '',
            r.seo_description ?? payload.seoDescription ?? '',
            r.updated_at ?? payload.updatedAt ?? '',
          ];
        }),
      );

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: 'csv_exported',
        entityType: 'product',
        entityId: 'products_csv',
        changes: { resource: 'products', rows: rows.length },
      });
      return csvDownloadResponse(`mk-traders-products-${dateStamp}.csv`, csv);
    }

    if (resource === 'inventory') {
      let rows: Record<string, unknown>[] = runtimeState.products;
      if (isSupabaseConfigured(env)) {
        const res = await supabaseAdminFetch(
          env,
          'products?select=id,name,category_slug,status,availability,stock_quantity,low_stock_threshold,payload,updated_at&order=updated_at.desc&limit=2000',
          { method: 'GET' },
        );
        if (res && res.ok) {
          rows = (await res.json()) as Record<string, unknown>[];
        }
      }

      const csv = buildCsvDocument(
        [
          'Product ID',
          'Product Name',
          'Category',
          'Primary SKU',
          'Status',
          'Availability',
          'Stock Quantity',
          'Low Stock Threshold',
          'Updated At',
        ],
        rows.map((r) => {
          const payload = (r.payload || r) as Record<string, unknown>;
          const variants = Array.isArray(payload.variants)
            ? (payload.variants as Record<string, unknown>[])
            : [];
          return [
            r.id ?? payload.id ?? '',
            r.name ?? payload.name ?? '',
            r.category_slug ?? payload.category ?? '',
            variants[0]?.sku ?? '',
            r.status ?? payload.status ?? 'published',
            r.availability ?? payload.availability ?? 'in_stock',
            r.stock_quantity ?? payload.stockQuantity ?? '',
            r.low_stock_threshold ?? payload.lowStockThreshold ?? 10,
            r.updated_at ?? payload.updatedAt ?? '',
          ];
        }),
      );

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: 'csv_exported',
        entityType: 'inventory',
        entityId: 'inventory_csv',
        changes: { resource: 'inventory', rows: rows.length },
      });
      return csvDownloadResponse(`mk-traders-inventory-${dateStamp}.csv`, csv);
    }
  }

  return null;
}
