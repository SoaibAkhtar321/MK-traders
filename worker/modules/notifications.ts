import {
  BUSINESS_CONFIG,
  buildTelHref,
  buildWhatsAppChatUrl,
} from '../../src/config/business';
import { isSupabaseConfigured, runtimeState, supabaseAdminFetch } from '../lib/state';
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
  provider: 'resend' | 'none';
  messageId?: string;
  reason?: string;
}

interface StoreSupportContact {
  brandName: string;
  phoneNumber: string;
  whatsappNumber: string;
  salesEmail: string;
}

export function isEmailConfigured(env: Env): boolean {
  return Boolean(env.EMAIL_API_KEY?.trim() && env.EMAIL_FROM?.trim());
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
    trackingUrl?: string;
    courierName?: string;
    trackingNumber?: string;
    supportContact?: Partial<StoreSupportContact>;
  },
): { subject: string; html: string; text: string } {
  const name = escapeHtml(data.customerName || 'Customer');
  const ord = escapeHtml(data.orderNumber);
  const amount = `₹${Math.round(data.totalINR).toLocaleString('en-IN')}`;
  const brand = escapeHtml(data.supportContact?.brandName || BUSINESS_CONFIG.brandName);
  const supportPhone = data.supportContact?.phoneNumber || BUSINESS_CONFIG.phonePlaceholder;
  const supportWa = data.supportContact?.whatsappNumber || supportPhone || BUSINESS_CONFIG.whatsappPlaceholder;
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

/**
 * Sends a real transactional email via Resend when EMAIL_API_KEY + EMAIL_FROM are set.
 * Never fabricates email delivery when credentials are absent.
 */
export async function sendOrderNotification(
  env: Env,
  event: OrderEmailEvent,
  recipientEmail: string,
  data: {
    orderNumber: string;
    customerName: string;
    totalINR: number;
    trackingUrl?: string;
    courierName?: string;
    trackingNumber?: string;
  },
): Promise<NotificationResult> {
  if (!isEmailConfigured(env)) {
    return {
      sent: false,
      provider: 'none',
      reason: 'EMAIL_NOT_CONFIGURED',
    };
  }

  const to = recipientEmail.trim();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return {
      sent: false,
      provider: 'none',
      reason: 'INVALID_RECIPIENT',
    };
  }

  const supportContact = await resolveStoreSupportContact(env);
  const template = buildOrderEmailTemplate(event, { ...data, supportContact });
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.EMAIL_API_KEY!.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM!.trim(),
        to: [to],
        subject: template.subject,
        html: template.html,
        text: template.text,
      }),
    });

    if (!res.ok) {
      return {
        sent: false,
        provider: 'resend',
        reason: `RESEND_HTTP_${res.status}`,
      };
    }

    const body = (await res.json()) as { id?: string };
    return {
      sent: true,
      provider: 'resend',
      messageId: body.id,
    };
  } catch {
    return {
      sent: false,
      provider: 'resend',
      reason: 'NETWORK_ERROR',
    };
  }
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
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.includes('example.com')) {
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

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.EMAIL_API_KEY!.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM!.trim(),
        to: [to],
        subject,
        html,
        text: `${subject}\n${data.productName}${data.sku ? ` (${data.sku})` : ''} now has ${data.newQuantity} unit(s) remaining (threshold ${data.threshold}).`,
      }),
    });
    if (!res.ok) return { sent: false, provider: 'resend', reason: `RESEND_HTTP_${res.status}` };
    const body = (await res.json()) as { id?: string };
    return { sent: true, provider: 'resend', messageId: body.id };
  } catch {
    return { sent: false, provider: 'resend', reason: 'NETWORK_ERROR' };
  }
}

