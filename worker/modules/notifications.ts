import {
  BUSINESS_CONFIG,
  buildTelHref,
  buildWhatsAppChatUrl,
} from '../../src/config/business';
import {
  formatCurrencyMinorUnits,
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from '../../src/config/currency';
import { randomHex } from '../lib/crypto';
import {
  inspectSupabaseError,
  isSupabaseConfigured,
  runtimeState,
  supabaseAdminFetch,
  type LocalEmailOutboxRecord,
} from '../lib/state';
import type { Env } from '../types';

export type OrderEmailEvent =
  | 'order_received'
  | 'payment_confirmed'
  | 'order_shipped'
  | 'order_delivered'
  | 'order_cancelled'
  | 'refund_update';

export interface NotificationResult {
  sent: boolean;
  queued?: boolean;
  duplicate?: boolean;
  eventKey?: string;
  provider: 'resend' | 'none';
  messageId?: string;
  reason?: string;
}

export interface EmailOutboxFlushSummary {
  processed: number;
  sent: number;
  retried: number;
  failed: number;
  skipped: number;
}

interface StoreSupportContact {
  brandName: string;
  phoneNumber: string;
  whatsappNumber: string;
  salesEmail: string;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const RETRY_BACKOFF_MINUTES = [2, 10, 30, 120, 360];
const BLOCKED_TEST_DOMAINS = ['@example.com', '@example.org', '@example.net', '@test.local', '.invalid'];

export function isEmailConfigured(env: Env): boolean {
  return Boolean(env.EMAIL_API_KEY?.trim() && env.EMAIL_FROM?.trim());
}

export function isBlockedTestRecipient(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  return BLOCKED_TEST_DOMAINS.some((suffix) => normalized.endsWith(suffix));
}

export function computeNextRetryIso(attemptCount: number, nowMs = Date.now()): string {
  const idx = Math.max(0, Math.min(attemptCount - 1, RETRY_BACKOFF_MINUTES.length - 1));
  const delayMs = RETRY_BACKOFF_MINUTES[idx] * 60_000;
  return new Date(nowMs + delayMs).toISOString();
}

export function buildOrderEmailEventKey(
  event: OrderEmailEvent,
  data: {
    orderNumber: string;
    trackingNumber?: string;
    totalINR?: number;
    eventKeySuffix?: string;
  },
): string {
  if (data.eventKeySuffix) {
    return `${event}:${data.orderNumber}:${data.eventKeySuffix}`.slice(0, 180);
  }
  if (event === 'order_shipped' && data.trackingNumber) {
    return `${event}:${data.orderNumber}:${data.trackingNumber.trim()}`.slice(0, 180);
  }
  if (event === 'refund_update' && typeof data.totalINR === 'number') {
    return `${event}:${data.orderNumber}:${Math.round(data.totalINR)}`.slice(0, 180);
  }
  return `${event}:${data.orderNumber}`.slice(0, 180);
}

async function resolveStoreSupportContact(env: Env): Promise<StoreSupportContact> {
  const runtimePhone =
    typeof runtimeState.businessSettings?.phoneNumber === 'string' &&
    runtimeState.businessSettings.phoneNumber.trim()
      ? runtimeState.businessSettings.phoneNumber.trim()
      : BUSINESS_CONFIG.phonePlaceholder;
  const runtimeWa =
    typeof runtimeState.businessSettings?.whatsappNumber === 'string' &&
    runtimeState.businessSettings.whatsappNumber.trim()
      ? runtimeState.businessSettings.whatsappNumber.trim()
      : runtimePhone || BUSINESS_CONFIG.whatsappPlaceholder;
  const runtimeEmail =
    typeof runtimeState.businessSettings?.salesEmail === 'string' &&
    runtimeState.businessSettings.salesEmail.trim()
      ? runtimeState.businessSettings.salesEmail.trim()
      : BUSINESS_CONFIG.emailPlaceholder;
  const runtimeBrand =
    typeof runtimeState.businessSettings?.brandName === 'string' &&
    runtimeState.businessSettings.brandName.trim()
      ? runtimeState.businessSettings.brandName.trim()
      : BUSINESS_CONFIG.brandName;

  if (isSupabaseConfigured(env)) {
    try {
      const res = await supabaseAdminFetch(
        env,
        'business_settings?id=eq.default&select=brand_name,phone_number,whatsapp_number,sales_email&limit=1',
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Array<{
          brand_name?: string;
          phone_number?: string;
          whatsapp_number?: string;
          sales_email?: string;
        }>;
        const row = rows[0];
        if (row) {
          const phoneNumber = row.phone_number?.trim() || runtimePhone;
          return {
            brandName: row.brand_name?.trim() || runtimeBrand,
            phoneNumber,
            whatsappNumber: row.whatsapp_number?.trim() || phoneNumber || runtimeWa,
            salesEmail: row.sales_email?.trim() || runtimeEmail,
          };
        }
      }
    } catch {
      // Fallback cleanly to runtime/default contact config
    }
  }

  return {
    brandName: runtimeBrand,
    phoneNumber: runtimePhone,
    whatsappNumber: runtimeWa,
    salesEmail: runtimeEmail,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildOrderEmailTemplate(
  event: OrderEmailEvent,
  data: {
    orderNumber: string;
    customerName: string;
    totalINR: number;
    presentmentCurrency?: string;
    presentmentAmountSubunits?: number;
    trackingUrl?: string;
    courierName?: string;
    trackingNumber?: string;
    supportContact?: Partial<StoreSupportContact>;
  },
): { subject: string; html: string; text: string } {
  const name = escapeHtml(data.customerName || 'Customer');
  const ord = escapeHtml(data.orderNumber);
  const inrAmount = `₹${Math.round(data.totalINR).toLocaleString('en-IN')}`;
  const normalizedCurrency =
    typeof data.presentmentCurrency === 'string'
      ? data.presentmentCurrency.trim().toUpperCase()
      : 'INR';
  const amount =
    normalizedCurrency !== 'INR' &&
    isSupportedCurrency(normalizedCurrency) &&
    typeof data.presentmentAmountSubunits === 'number' &&
    data.presentmentAmountSubunits > 0
      ? `${formatCurrencyMinorUnits(Math.round(data.presentmentAmountSubunits), normalizedCurrency as SupportedCurrencyCode)} (${inrAmount})`
      : inrAmount;
  const brand = escapeHtml(data.supportContact?.brandName || BUSINESS_CONFIG.brandName);
  const supportPhone = data.supportContact?.phoneNumber || BUSINESS_CONFIG.phonePlaceholder;
  const supportWa =
    data.supportContact?.whatsappNumber || supportPhone || BUSINESS_CONFIG.whatsappPlaceholder;
  const supportEmail = data.supportContact?.salesEmail || BUSINESS_CONFIG.emailPlaceholder;
  const telHref = buildTelHref(supportPhone);
  const waHref = buildWhatsAppChatUrl(
    supportWa,
    `Hello ${data.supportContact?.brandName || BUSINESS_CONFIG.brandName}, I need assistance with order ${data.orderNumber}.`,
  );

  const titles: Record<OrderEmailEvent, string> = {
    order_received: `Order ${ord} Received — ${brand}`,
    payment_confirmed: `Payment Confirmed for Order ${ord} — ${brand}`,
    order_shipped: `Order ${ord} Has Been Shipped — ${brand}`,
    order_delivered: `Order ${ord} Delivered — ${brand}`,
    order_cancelled: `Order ${ord} Cancelled — ${brand}`,
    refund_update: `Refund Update for Order ${ord} — ${brand}`,
  };

  const summaries: Record<OrderEmailEvent, string> = {
    order_received: `Thank you, ${name}. We have received your order ${ord} totaling ${amount}.`,
    payment_confirmed: `Your payment of ${amount} for order ${ord} has been verified. Our team is preparing your items for dispatch.`,
    order_shipped: `Your order ${ord} has been dispatched${data.courierName ? ` via ${escapeHtml(data.courierName)}` : ''}${data.trackingNumber ? ` (Tracking: ${escapeHtml(data.trackingNumber)})` : ''}.`,
    order_delivered: `Your ${brand} order ${ord} has been marked as delivered.`,
    order_cancelled: `Your order ${ord} has been cancelled as requested.`,
    refund_update: `A verified refund update has been recorded for your order ${ord}.`,
  };

  const trackingBlock = data.trackingUrl
    ? `<p style="margin-top:16px;"><a href="${escapeHtml(data.trackingUrl)}" style="display:inline-block;padding:10px 18px;background:#173F32;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Track Order</a></p>`
    : '';

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#F8F6F1;color:#1F241E;">
      <div style="background:#102B24;color:#F0D89B;padding:16px 20px;border-radius:8px 8px 0 0;">
        <strong style="font-size:18px;">${brand}</strong>
      </div>
      <div style="background:#ffffff;padding:24px;border:1px solid #DED6C6;border-top:none;border-radius:0 0 8px 8px;">
        <h2 style="margin:0 0 12px;color:#141914;font-size:18px;">${titles[event]}</h2>
        <p style="font-size:14px;line-height:1.6;color:#2E352D;">${summaries[event]}</p>
        ${trackingBlock}
        <p style="margin-top:20px;padding-top:16px;border-top:1px solid #EFEAE0;font-size:12px;line-height:1.6;color:#2E352D;">
          Need help with this order? Call <a href="${escapeHtml(telHref)}" style="color:#173F32;font-weight:600;text-decoration:none;">${escapeHtml(supportPhone)}</a>,
          <a href="${escapeHtml(waHref)}" style="color:#173F32;font-weight:600;text-decoration:none;">Chat on WhatsApp</a>,
          or email <a href="mailto:${escapeHtml(supportEmail)}" style="color:#173F32;font-weight:600;text-decoration:none;">${escapeHtml(supportEmail)}</a>.
        </p>
        <p style="margin-top:12px;font-size:12px;color:#5B6158;">Order Reference: ${ord}</p>
      </div>
    </div>
  `.trim();

  const text = `${titles[event]}\n\n${summaries[event]}${data.trackingUrl ? `\nTrack Order: ${data.trackingUrl}` : ''}\n\nSupport Phone: ${supportPhone}\nChat on WhatsApp: ${waHref}\nEmail: ${supportEmail}`;
  return { subject: titles[event], html, text };
}

async function deliverViaResend(
  env: Env,
  payload: { to: string; subject: string; html: string; text: string },
): Promise<{ ok: true; messageId?: string } | { ok: false; reason: string }> {
  if (!isEmailConfigured(env)) {
    return { ok: false, reason: 'EMAIL_NOT_CONFIGURED' };
  }
  if (isBlockedTestRecipient(payload.to)) {
    return { ok: false, reason: 'TEST_RECIPIENT_BLOCKED' };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.EMAIL_API_KEY!.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM!.trim(),
        to: [payload.to],
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      }),
    });

    if (!res.ok) {
      return { ok: false, reason: `RESEND_HTTP_${res.status}` };
    }

    const body = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: true, messageId: body.id };
  } catch {
    return { ok: false, reason: 'NETWORK_ERROR' };
  }
}

interface OutboxEnqueueInput {
  eventKey: string;
  eventType: string;
  orderNumber?: string | null;
  recipientEmail: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  maxAttempts?: number;
}

async function upsertOutboxEntry(
  env: Env,
  input: OutboxEnqueueInput,
): Promise<{ status: 'created' | 'duplicate'; id: string; attemptCount: number; maxAttempts: number }> {
  const nowIso = new Date().toISOString();
  const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

  if (isSupabaseConfigured(env)) {
    const existingRes = await supabaseAdminFetch(
      env,
      `email_outbox?event_key=eq.${encodeURIComponent(input.eventKey)}&select=id,status,attempt_count,max_attempts&limit=1`,
      { method: 'GET' },
    );
    if (existingRes && existingRes.ok) {
      const rows = (await existingRes.json().catch(() => [])) as Array<{
        id: string;
        status: string;
        attempt_count: number;
        max_attempts: number;
      }>;
      if (rows[0]) {
        return {
          status: 'duplicate',
          id: rows[0].id,
          attemptCount: Number(rows[0].attempt_count) || 0,
          maxAttempts: Number(rows[0].max_attempts) || maxAttempts,
        };
      }
    }

    const insertRes = await supabaseAdminFetch(env, 'email_outbox?on_conflict=event_key', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify({
        event_key: input.eventKey,
        event_type: input.eventType,
        order_number: input.orderNumber || null,
        recipient_email: input.recipientEmail,
        subject: input.subject,
        html_body: input.htmlBody,
        text_body: input.textBody,
        status: 'processing',
        attempt_count: 1,
        max_attempts: maxAttempts,
        next_retry_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      }),
    });

    if (insertRes && insertRes.ok) {
      const inserted = (await insertRes.json().catch(() => [])) as Array<{ id?: string }>;
      if (inserted[0]?.id) {
        return { status: 'created', id: inserted[0].id, attemptCount: 1, maxAttempts };
      }
      // Empty representation with ignore-duplicates means another worker won the unique event_key
      return { status: 'duplicate', id: '', attemptCount: 1, maxAttempts };
    }

    await inspectSupabaseError('email_outbox_insert', insertRes, 'Failed to enqueue email outbox row');
    return { status: 'created', id: '', attemptCount: 1, maxAttempts };
  }

  // Local dev / unit test outbox
  const existing = runtimeState.emailOutbox.get(input.eventKey);
  if (existing) {
    return {
      status: 'duplicate',
      id: existing.id,
      attemptCount: existing.attemptCount,
      maxAttempts: existing.maxAttempts,
    };
  }

  const record: LocalEmailOutboxRecord = {
    id: `eml_${randomHex(6)}`,
    eventKey: input.eventKey,
    eventType: input.eventType,
    orderNumber: input.orderNumber || null,
    recipientEmail: input.recipientEmail,
    subject: input.subject,
    htmlBody: input.htmlBody,
    textBody: input.textBody,
    status: 'processing',
    attemptCount: 1,
    maxAttempts,
    nextRetryAt: nowIso,
    lastError: null,
    providerMessageId: null,
    sentAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  runtimeState.emailOutbox.set(input.eventKey, record);
  return { status: 'created', id: record.id, attemptCount: 1, maxAttempts };
}

async function markOutboxSent(
  env: Env,
  id: string,
  eventKey: string,
  messageId?: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  if (isSupabaseConfigured(env) && id) {
    const res = await supabaseAdminFetch(
      env,
      `email_outbox?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          status: 'sent',
          provider_message_id: messageId || null,
          last_error: null,
          sent_at: nowIso,
          updated_at: nowIso,
        }),
      },
    );
    if (!res || !res.ok) {
      await inspectSupabaseError('email_outbox_mark_sent', res, 'Failed to mark email sent');
    }
    return;
  }

  const local = runtimeState.emailOutbox.get(eventKey);
  if (local) {
    local.status = 'sent';
    local.providerMessageId = messageId || null;
    local.lastError = null;
    local.sentAt = nowIso;
    local.updatedAt = nowIso;
  }
}

async function markOutboxRetryOrFailed(
  env: Env,
  id: string,
  eventKey: string,
  attemptCount: number,
  maxAttempts: number,
  reason: string,
  terminal = false,
): Promise<'pending' | 'failed'> {
  const nowIso = new Date().toISOString();
  const finalStatus: 'pending' | 'failed' =
    terminal || attemptCount >= maxAttempts ? 'failed' : 'pending';
  const nextRetryAt =
    finalStatus === 'pending' ? computeNextRetryIso(attemptCount) : nowIso;

  if (isSupabaseConfigured(env) && id) {
    const res = await supabaseAdminFetch(
      env,
      `email_outbox?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          status: finalStatus,
          last_error: reason.slice(0, 300),
          next_retry_at: nextRetryAt,
          updated_at: nowIso,
        }),
      },
    );
    if (!res || !res.ok) {
      await inspectSupabaseError('email_outbox_mark_retry', res, 'Failed to update email outbox retry state');
    }
    return finalStatus;
  }

  const local = runtimeState.emailOutbox.get(eventKey);
  if (local) {
    local.status = finalStatus;
    local.lastError = reason.slice(0, 300);
    local.nextRetryAt = nextRetryAt;
    local.updatedAt = nowIso;
  }
  return finalStatus;
}

/**
 * Persistently enqueues and attempts immediate delivery of a transactional order email via Resend.
 * - Deduplicates by `eventKey` so webhook retries or duplicate clicks never double-send.
 * - Transient failures stay in `email_outbox` with bounded exponential backoff for Cron retry.
 * - Never sends live Resend requests to placeholder/test domains (`@example.com`, `.invalid`, etc.).
 */
export async function sendOrderNotification(
  env: Env,
  event: OrderEmailEvent,
  recipientEmail: string,
  data: {
    orderNumber: string;
    customerName: string;
    totalINR: number;
    presentmentCurrency?: string;
    presentmentAmountSubunits?: number;
    trackingUrl?: string;
    courierName?: string;
    trackingNumber?: string;
    eventKeySuffix?: string;
  },
): Promise<NotificationResult> {
  const to = recipientEmail.trim();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return {
      sent: false,
      provider: 'none',
      reason: 'INVALID_RECIPIENT',
    };
  }

  if (isBlockedTestRecipient(to)) {
    return {
      sent: false,
      provider: 'none',
      reason: 'TEST_RECIPIENT_BLOCKED',
    };
  }

  const eventKey = buildOrderEmailEventKey(event, data);
  const supportContact = await resolveStoreSupportContact(env);
  const template = buildOrderEmailTemplate(event, { ...data, supportContact });

  const enqueued = await upsertOutboxEntry(env, {
    eventKey,
    eventType: event,
    orderNumber: data.orderNumber,
    recipientEmail: to,
    subject: template.subject,
    htmlBody: template.html,
    textBody: template.text,
  });

  if (enqueued.status === 'duplicate') {
    return {
      sent: false,
      queued: false,
      duplicate: true,
      eventKey,
      provider: isEmailConfigured(env) ? 'resend' : 'none',
      reason: 'DUPLICATE_EVENT',
    };
  }

  if (!isEmailConfigured(env)) {
    await markOutboxRetryOrFailed(
      env,
      enqueued.id,
      eventKey,
      enqueued.attemptCount,
      enqueued.maxAttempts,
      'EMAIL_NOT_CONFIGURED',
      false,
    );
    return {
      sent: false,
      queued: true,
      eventKey,
      provider: 'none',
      reason: 'EMAIL_NOT_CONFIGURED',
    };
  }

  const delivery = await deliverViaResend(env, {
    to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  });

  if (delivery.ok) {
    await markOutboxSent(env, enqueued.id, eventKey, delivery.messageId);
    return {
      sent: true,
      queued: false,
      eventKey,
      provider: 'resend',
      messageId: delivery.messageId,
    };
  }

  await markOutboxRetryOrFailed(
    env,
    enqueued.id,
    eventKey,
    enqueued.attemptCount,
    enqueued.maxAttempts,
    delivery.reason,
    delivery.reason === 'TEST_RECIPIENT_BLOCKED',
  );

  return {
    sent: false,
    queued: true,
    eventKey,
    provider: 'resend',
    reason: delivery.reason,
  };
}

/**
 * Scheduled Cron worker processor: atomically claims due rows from `email_outbox`
 * and retries delivery with bounded exponential backoff.
 */
export async function processEmailOutbox(
  env: Env,
  limit = 20,
  nowMs = Date.now(),
): Promise<EmailOutboxFlushSummary> {
  const summary: EmailOutboxFlushSummary = {
    processed: 0,
    sent: 0,
    retried: 0,
    failed: 0,
    skipped: 0,
  };

  if (!isEmailConfigured(env)) {
    return summary;
  }

  if (isSupabaseConfigured(env)) {
    const claimRes = await supabaseAdminFetch(env, 'rpc/claim_due_email_outbox', {
      method: 'POST',
      body: JSON.stringify({ p_limit: Math.max(1, Math.min(limit, 100)) }),
    });
    if (!claimRes || !claimRes.ok) {
      await inspectSupabaseError('claim_due_email_outbox', claimRes, 'Failed to claim due email outbox rows');
      return summary;
    }

    const claimed = (await claimRes.json().catch(() => [])) as Array<{
      id: string;
      event_key: string;
      recipient_email: string;
      subject: string;
      html_body: string;
      text_body: string;
      attempt_count: number;
      max_attempts: number;
    }>;

    for (const row of claimed) {
      summary.processed += 1;
      if (isBlockedTestRecipient(row.recipient_email)) {
        await markOutboxRetryOrFailed(
          env,
          row.id,
          row.event_key,
          row.attempt_count,
          row.max_attempts,
          'TEST_RECIPIENT_BLOCKED',
          true,
        );
        summary.skipped += 1;
        continue;
      }

      const delivery = await deliverViaResend(env, {
        to: row.recipient_email,
        subject: row.subject,
        html: row.html_body,
        text: row.text_body,
      });

      if (delivery.ok) {
        await markOutboxSent(env, row.id, row.event_key, delivery.messageId);
        summary.sent += 1;
      } else {
        const nextStatus = await markOutboxRetryOrFailed(
          env,
          row.id,
          row.event_key,
          row.attempt_count,
          row.max_attempts,
          delivery.reason,
        );
        if (nextStatus === 'failed') summary.failed += 1;
        else summary.retried += 1;
      }
    }

    return summary;
  }

  // Local dev / unit test outbox processor
  const dueRows = Array.from(runtimeState.emailOutbox.values())
    .filter(
      (row) =>
        row.status === 'pending' &&
        row.attemptCount < row.maxAttempts &&
        Date.parse(row.nextRetryAt) <= nowMs,
    )
    .sort((a, b) => Date.parse(a.nextRetryAt) - Date.parse(b.nextRetryAt))
    .slice(0, Math.max(1, Math.min(limit, 100)));

  for (const row of dueRows) {
    row.status = 'processing';
    row.attemptCount += 1;
    row.updatedAt = new Date(nowMs).toISOString();
    summary.processed += 1;

    if (isBlockedTestRecipient(row.recipientEmail)) {
      await markOutboxRetryOrFailed(
        env,
        row.id,
        row.eventKey,
        row.attemptCount,
        row.maxAttempts,
        'TEST_RECIPIENT_BLOCKED',
        true,
      );
      summary.skipped += 1;
      continue;
    }

    const delivery = await deliverViaResend(env, {
      to: row.recipientEmail,
      subject: row.subject,
      html: row.htmlBody,
      text: row.textBody,
    });

    if (delivery.ok) {
      await markOutboxSent(env, row.id, row.eventKey, delivery.messageId);
      summary.sent += 1;
    } else {
      const nextStatus = await markOutboxRetryOrFailed(
        env,
        row.id,
        row.eventKey,
        row.attemptCount,
        row.maxAttempts,
        delivery.reason,
      );
      if (nextStatus === 'failed') summary.failed += 1;
      else summary.retried += 1;
    }
  }

  return summary;
}

/**
 * Sends a low-stock alert email to the configured admin/store contact email via Resend.
 */
export async function sendLowStockAdminNotification(
  env: Env,
  recipientEmail: string,
  data: {
    productId: string;
    productName: string;
    sku?: string | null;
    newQuantity: number;
    threshold: number;
    reason?: string;
  },
): Promise<NotificationResult> {
  if (!isEmailConfigured(env)) {
    return { sent: false, provider: 'none', reason: 'EMAIL_NOT_CONFIGURED' };
  }
  const to = recipientEmail.trim();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || isBlockedTestRecipient(to)) {
    return { sent: false, provider: 'none', reason: 'INVALID_RECIPIENT' };
  }

  const prodName = escapeHtml(data.productName || data.productId);
  const skuLabel = data.sku ? ` (SKU: ${escapeHtml(data.sku)})` : '';
  const subject = `[Low Stock Alert] ${data.productName || data.productId} — ${data.newQuantity} left`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:540px;margin:0 auto;padding:24px;background:#F8F6F1;color:#1F241E;">
      <div style="background:#8F2420;color:#ffffff;padding:14px 18px;border-radius:8px 8px 0 0;">
        <strong>MK Traders — Inventory Low-Stock Alert</strong>
      </div>
      <div style="background:#ffffff;padding:20px;border:1px solid #DED6C6;border-top:none;border-radius:0 0 8px 8px;">
        <p style="margin:0 0 10px;font-size:14px;"><strong>${prodName}</strong>${skuLabel} has reached <strong>${data.newQuantity} unit(s)</strong> (alert threshold: ${data.threshold}).</p>
        ${data.reason ? `<p style="margin:0 0 10px;font-size:13px;color:#454D43;">Trigger: ${escapeHtml(data.reason)}</p>` : ''}
        <p style="margin:0;font-size:12px;color:#5B6158;">Review stock levels in MK Traders Admin → Inventory.</p>
      </div>
    </div>
  `.trim();

  const delivery = await deliverViaResend(env, {
    to,
    subject,
    html,
    text: `${subject}\n${data.productName}${data.sku ? ` (${data.sku})` : ''} now has ${data.newQuantity} unit(s) remaining (threshold ${data.threshold}).`,
  });

  if (delivery.ok) {
    return { sent: true, provider: 'resend', messageId: delivery.messageId };
  }
  return { sent: false, provider: 'resend', reason: delivery.reason };
}
