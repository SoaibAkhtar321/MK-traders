import { describe, expect, it } from 'vitest';
import {
  BUSINESS_CONFIG,
  DEFAULT_BUSINESS_SETTINGS,
  areBankTransferDetailsConfigured,
  buildGoogleMapsDirectionsUrl,
  buildGoogleMapsEmbedUrl,
  buildGoogleMapsPlaceUrl,
  buildTelHref,
  buildWhatsAppChatUrl,
  isDemoPromosEnabled,
  normalizeWhatsAppDigits,
  resolveShowroomLocation,
} from '../../src/config/business';
import { buildOrganizationJsonLd, isPlaceholderBusinessValue } from '../../src/lib/seo';
import { buildOrderEmailTemplate } from '../../worker/modules/notifications';

describe('business contact, showroom location, SEO JSON-LD, and notification templates', () => {
  it('uses +91 80573 84418 as the canonical contact and WhatsApp number', () => {
    expect(BUSINESS_CONFIG.phonePlaceholder).toBe('+91 80573 84418');
    expect(BUSINESS_CONFIG.whatsappPlaceholder).toBe('+91 80573 84418');
    expect(DEFAULT_BUSINESS_SETTINGS.phoneNumber).toBe('+91 80573 84418');
    expect(DEFAULT_BUSINESS_SETTINGS.whatsappNumber).toBe('+91 80573 84418');

    expect(buildTelHref(BUSINESS_CONFIG.phonePlaceholder)).toBe('tel:+918057384418');
    expect(buildTelHref('8057384418')).toBe('tel:+918057384418');
    expect(buildTelHref('+91 00000 00000')).toBe('tel:+918057384418');

    expect(normalizeWhatsAppDigits('8057384418')).toBe('918057384418');
    expect(buildWhatsAppChatUrl(BUSINESS_CONFIG.whatsappPlaceholder)).toBe(
      'https://wa.me/918057384418',
    );
    expect(buildWhatsAppChatUrl('+91 80573 84418', 'Hello MK Traders')).toContain(
      'https://wa.me/918057384418?text=',
    );
  });

  it('distinguishes verified business values from placeholder strings', () => {
    expect(isPlaceholderBusinessValue('+91 80573 84418')).toBe(false);
    expect(isPlaceholderBusinessValue('09AEOPH3299C2Z8')).toBe(false);
    expect(isPlaceholderBusinessValue('+91 00000 00000')).toBe(true);
    expect(isPlaceholderBusinessValue('[Insert FSSAI License Number]')).toBe(true);
    expect(isPlaceholderBusinessValue('https://example.com')).toBe(true);
  });

  it('resolves exact showroom coordinates and map URLs', () => {
    const loc = resolveShowroomLocation(DEFAULT_BUSINESS_SETTINGS);
    expect(loc.label).toBe('MK Traders Showroom');
    expect(loc.latText).toBe('28.9055750');
    expect(loc.lngText).toBe('79.0057781');

    expect(buildGoogleMapsEmbedUrl(loc.latitude, loc.longitude)).toBe(
      'https://www.google.com/maps?q=28.9055750,79.0057781&z=17&output=embed',
    );
    expect(buildGoogleMapsPlaceUrl(loc.latitude, loc.longitude)).toBe(
      'https://www.google.com/maps/search/?api=1&query=28.9055750,79.0057781',
    );
    expect(buildGoogleMapsDirectionsUrl(loc.latitude, loc.longitude)).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=28.9055750,79.0057781',
    );
  });

  it('emits verified telephone, GeoCoordinates, and hasMap in Organization/LocalBusiness JSON-LD', () => {
    const jsonLd = buildOrganizationJsonLd(DEFAULT_BUSINESS_SETTINGS) as Record<string, unknown>;
    expect(jsonLd['@type']).toEqual(['Organization', 'LocalBusiness']);
    expect(jsonLd.telephone).toBe('+91 80573 84418');
    expect(jsonLd.hasMap).toBe(
      'https://www.google.com/maps/search/?api=1&query=28.9055750,79.0057781',
    );
    expect(jsonLd.geo).toEqual({
      '@type': 'GeoCoordinates',
      latitude: 28.905575,
      longitude: 79.0057781,
    });
    expect(jsonLd.contactPoint).toMatchObject({
      '@type': 'ContactPoint',
      telephone: '+91 80573 84418',
      contactType: 'sales',
    });
  });

  it('includes tel and WhatsApp links in order notification email templates', () => {
    const email = buildOrderEmailTemplate('order_received', {
      orderNumber: 'MKT-2026-ABC123',
      customerName: 'Khalid',
      totalINR: 5000,
    });
    expect(email.html).toContain('href="tel:+918057384418"');
    expect(email.html).toContain('https://wa.me/918057384418');
    expect(email.text).toContain('+91 80573 84418');
  });

  it('reports bank transfer placeholder state and promo production gating accurately', () => {
    expect(areBankTransferDetailsConfigured()).toBe(false);
    expect(isDemoPromosEnabled(undefined, true)).toBe(false);
    expect(isDemoPromosEnabled('false', false)).toBe(false);
    expect(isDemoPromosEnabled(undefined, false)).toBe(true);
    expect(isDemoPromosEnabled('true', true)).toBe(true);
  });
});
