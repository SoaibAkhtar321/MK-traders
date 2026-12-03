import {
  BUSINESS_CONFIG,
  buildGoogleMapsPlaceUrl,
  buildWhatsAppChatUrl,
  resolveShowroomLocation,
} from '../../config/business';
import {
  getSiteUrl,
  isPlaceholderBusinessValue,
  sanitizeBusinessValue,
} from '../../lib/seo';
import {
  getServerBusinessSettings,
  getServerCatalog,
  getServerCategories,
} from '../../lib/server/catalog';

export const revalidate = 300;

export async function GET(): Promise<Response> {
  const siteUrl = getSiteUrl();
  const [settings, categories, products] = await Promise.all([
    getServerBusinessSettings(),
    getServerCategories(),
    getServerCatalog(),
  ]);

  const brandName = sanitizeBusinessValue(settings.brandName) || 'MK Traders';
  const legalName = sanitizeBusinessValue(BUSINESS_CONFIG.legalNamePlaceholder);
  const gstin = sanitizeBusinessValue(BUSINESS_CONFIG.credentialsPlaceholders.gstin);
  const iec = sanitizeBusinessValue(BUSINESS_CONFIG.credentialsPlaceholders.iec);
  const udyam = sanitizeBusinessValue(BUSINESS_CONFIG.credentialsPlaceholders.msme);
  const salesEmail = sanitizeBusinessValue(settings.salesEmail);
  const exportEmail = sanitizeBusinessValue(settings.exportEmail);
  const phone = sanitizeBusinessValue(settings.phoneNumber);
  const whatsapp = sanitizeBusinessValue(settings.whatsappNumber) || phone;
  const address = sanitizeBusinessValue(settings.address);
  const hours = sanitizeBusinessValue(settings.businessHours);
  const showroom = resolveShowroomLocation(settings);
  const showroomMapUrl = buildGoogleMapsPlaceUrl(showroom.latitude, showroom.longitude);

  const lines: string[] = [
    `# ${brandName} — Complete Catalog & Trade Reference`,
    '',
    `Source URL: ${siteUrl}`,
    `Summary URL: ${siteUrl}/llms.txt`,
    `Sitemap: ${siteUrl}/sitemap.xml`,
    '',
    '## Overview',
    `${brandName} is an Indian multi-category retail, wholesale, and export marketplace serving domestic India customers and international buyers across six core trade categories.`,
  ];

  const contactLines: string[] = [];
  if (legalName) contactLines.push(`- Legal Entity: ${legalName}`);
  if (gstin) contactLines.push(`- GSTIN: ${gstin}`);
  if (iec) contactLines.push(`- Import Export Code (IEC): ${iec}`);
  if (udyam) contactLines.push(`- Udyam Registration (MSME): ${udyam}`);
  if (salesEmail) contactLines.push(`- Sales Email: ${salesEmail}`);
  if (exportEmail && exportEmail !== salesEmail) contactLines.push(`- Export Desk Email: ${exportEmail}`);
  if (phone) contactLines.push(`- Telephone: ${phone}`);
  if (whatsapp) contactLines.push(`- WhatsApp: ${whatsapp} (${buildWhatsAppChatUrl(whatsapp)})`);
  if (address) contactLines.push(`- Registered Address: ${address}`);
  contactLines.push(`- Showroom Location: ${showroom.label} (${showroom.latText}, ${showroom.lngText})`);
  contactLines.push(`- Showroom Google Maps: ${showroomMapUrl}`);
  if (hours) contactLines.push(`- Business Hours: ${hours}`);

  if (contactLines.length > 0) {
    lines.push('', '## Verified Business Details & Showroom', ...contactLines);
  }

  lines.push('', '## Categories');
  for (const cat of categories) {
    lines.push(`### ${cat.name}`);
    lines.push(`- URL: ${siteUrl}/category/${cat.slug}`);
    lines.push(`- Summary: ${cat.tagline}`);
    if (cat.introParagraph) {
      lines.push(`- Details: ${cat.introParagraph}`);
    }
    if (cat.subcategories?.length) {
      lines.push(`- Subcategories: ${cat.subcategories.join(', ')}`);
    }
    if (cat.faqEntries?.length) {
      lines.push('- FAQs:');
      for (const faq of cat.faqEntries) {
        if (faq.question?.trim() && faq.answer?.trim()) {
          lines.push(`  - Q: ${faq.question.trim()}`);
          lines.push(`    A: ${faq.answer.trim()}`);
        }
      }
    }
    lines.push('');
  }

  lines.push(`## Published Product Catalog (${products.length} items)`);
  for (const product of products) {
    lines.push(`### ${product.name}`);
    lines.push(`- URL: ${siteUrl}/product/${product.slug}`);
    lines.push(`- Category: ${product.categoryName}${product.subcategory ? ` / ${product.subcategory}` : ''}`);
    lines.push(`- Availability: ${product.availability}`);
    if (product.shortSubtitle) {
      lines.push(`- Summary: ${product.shortSubtitle}`);
    }
    if (product.description) {
      lines.push(`- Description: ${product.description}`);
    }
    if (product.variants.length > 0) {
      lines.push('- Pack Variants & INR Pricing:');
      for (const v of product.variants) {
        const stockText = v.inStock ? 'In Stock' : 'Out of Stock';
        lines.push(
          `  - ${v.label} (SKU: ${v.sku}) — ₹${v.priceINR.toLocaleString('en-IN')} / ${v.sellingUnit}, MOQ ${v.minOrderQty}, ${stockText}`,
        );
      }
    }
    const cleanSpecs = product.specifications.filter(
      (spec) => spec.label?.trim() && !isPlaceholderBusinessValue(spec.value),
    );
    if (cleanSpecs.length > 0) {
      lines.push('- Specifications:');
      for (const spec of cleanSpecs) {
        lines.push(`  - ${spec.label}: ${spec.value}`);
      }
    }
    if (product.faqEntries?.length) {
      lines.push('- Product FAQs:');
      for (const faq of product.faqEntries) {
        if (faq.question?.trim() && faq.answer?.trim()) {
          lines.push(`  - Q: ${faq.question.trim()}`);
          lines.push(`    A: ${faq.answer.trim()}`);
        }
      }
    }
    lines.push('');
  }

  return new Response(`${lines.join('\n')}\n`, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
    },
  });
}
