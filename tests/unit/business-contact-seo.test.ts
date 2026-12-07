import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ASSETS, CATEGORIES } from '../../src/data/categories';
import { FAQ_GROUPS } from '../../src/data/faqs';
import { PRODUCTS } from '../../src/data/products';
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

  it('contains zero demo/editable/insert placeholders across storefront catalog, categories, FAQs, and pages', () => {
    const forbiddenPattern = /\(Demo\)|\(Editable[^)]*\)|\[Insert[^\]]*\]|\[Editable[^\]]*\]/i;

    for (const cat of CATEGORIES) {
      expect(cat.tagline).not.toMatch(forbiddenPattern);
      expect(cat.introHeading).not.toMatch(forbiddenPattern);
      expect(cat.introParagraph).not.toMatch(forbiddenPattern);
      expect(cat.seoDescription).not.toMatch(forbiddenPattern);
    }

    for (const grp of FAQ_GROUPS) {
      expect(grp.group).not.toMatch(forbiddenPattern);
      for (const item of grp.items) {
        expect(item.q).not.toMatch(forbiddenPattern);
        expect(item.a).not.toMatch(forbiddenPattern);
      }
    }

    for (const product of PRODUCTS) {
      expect(product.name).not.toMatch(forbiddenPattern);
      expect(product.description).not.toMatch(forbiddenPattern);
      expect(product.stockStatusLabel).not.toMatch(forbiddenPattern);
      expect(product.seoDescription).not.toMatch(forbiddenPattern);
      for (const spec of product.specifications) {
        expect(spec.label).not.toMatch(forbiddenPattern);
        expect(spec.value).not.toMatch(forbiddenPattern);
      }
      for (const variant of product.variants) {
        expect(variant.label).not.toMatch(forbiddenPattern);
        expect(variant.sellingUnit).not.toMatch(forbiddenPattern);
      }
    }

    const aboutSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/views/AboutPage.tsx'),
      'utf8',
    );
    expect(aboutSource).not.toContain('Editable Company Overview Placeholder');
  });

  it('ships valid compressed storefront images, real ICO favicon, and PWA PNG icons', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    for (const assetPath of Object.values(ASSETS)) {
      const fullPath = path.join(publicDir, assetPath.replace(/^\/+/, ''));
      expect(fs.existsSync(fullPath)).toBe(true);
      const size = fs.statSync(fullPath).size;
      expect(size).toBeGreaterThan(1024);
      expect(size).toBeLessThan(600 * 1024);
    }

    const faviconBuf = fs.readFileSync(path.join(publicDir, 'favicon.ico'));
    // Valid MS Windows ICO signature: 00 00 01 00
    expect(faviconBuf[0]).toBe(0x00);
    expect(faviconBuf[1]).toBe(0x00);
    expect(faviconBuf[2]).toBe(0x01);
    expect(faviconBuf[3]).toBe(0x00);
    expect(faviconBuf.length).toBeLessThan(50 * 1024);

    for (const iconRel of [
      'assets/icons/favicon-32x32.png',
      'assets/icons/apple-touch-icon.png',
      'assets/icons/icon-192.png',
      'assets/icons/icon-512.png',
    ]) {
      const iconPath = path.join(publicDir, iconRel);
      expect(fs.existsSync(iconPath)).toBe(true);
    }
  });

  it('never leaks secret credentials or reads private process.env secrets in client bundles', () => {
    const srcRoot = path.resolve(process.cwd(), 'src');
    const credentialPrefixes = [
      'rzp_live_',
      'rzp_test_',
      'sk_live_',
      'whsec_',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.',
    ];
    const clientDirs = ['components', 'views', 'context', 'hooks', 'services', 'data'];

    const walk = (dir: string): string[] => {
      if (!fs.existsSync(dir)) return [];
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...walk(full));
        } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
          files.push(full);
        }
      }
      return files;
    };

    for (const filePath of walk(srcRoot)) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const prefix of credentialPrefixes) {
        expect(content.includes(prefix), `${filePath} must not contain credential ${prefix}`).toBe(
          false,
        );
      }
    }

    for (const dirName of clientDirs) {
      for (const filePath of walk(path.join(srcRoot, dirName))) {
        const content = fs.readFileSync(filePath, 'utf8');
        const envMatches = [...content.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]);
        for (const envName of envMatches) {
          const allowed = envName.startsWith('NEXT_PUBLIC_') || envName === 'NODE_ENV';
          expect(allowed, `${filePath} must not access private env ${envName}`).toBe(true);
        }
      }
    }
  });
});
