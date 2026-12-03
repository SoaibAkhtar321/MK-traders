import {
  BUSINESS_CONFIG,
  buildGoogleMapsPlaceUrl,
  buildWhatsAppChatUrl,
  resolveShowroomLocation,
} from '../../config/business';
import { getSiteUrl, sanitizeBusinessValue } from '../../lib/seo';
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
    `# ${brandName}`,
    '',
    `> Indian multi-category retail, wholesale, and export marketplace supplying Basmati rice & grains, natural honey, Indian spices & masala, clothing & textiles, handcrafted copper & brass utensils, and heavy-duty gate hardware.`,
    '',
    '## Storefront & Key Pages',
    `- [Homepage](${siteUrl}/): Featured collections, bestsellers, and multi-category Indian trade storefront.`,
    `- [Full Catalog](${siteUrl}/shop): Browse all published retail and wholesale packs with live INR pricing.`,
    `- [All Categories](${siteUrl}/categories): Explore all ${categories.length} product categories.`,
    `- [Bulk & Wholesale Orders](${siteUrl}/bulk-orders): Request wholesale pricing, custom carton packing, and export quotations.`,
    `- [Contact & Showroom](${siteUrl}/contact): Contact trade desk, view showroom map (${showroom.latText}, ${showroom.lngText}), and submit bulk enquiries.`,
    `- [Frequently Asked Questions](${siteUrl}/faq): Ordering, MOQ, shipping, GST invoicing, and export documentation.`,
    `- [Full Catalog Index for AI Agents](${siteUrl}/llms-full.txt): Complete structured product specifications, pack variants, and pricing.`,
    '',
    '## Product Categories',
    ...categories.map(
      (cat) => `- [${cat.name}](${siteUrl}/category/${cat.slug}): ${cat.tagline}`,
    ),
    '',
    `## Featured Published Products (${products.length} total)`,
    ...products.slice(0, 24).map((p) => {
      const prices = p.variants.map((v) => v.priceINR).filter((n) => Number.isFinite(n) && n > 0);
      const minPrice = prices.length > 0 ? Math.min(...prices) : null;
      const priceText = minPrice !== null ? `Starting at ₹${minPrice.toLocaleString('en-IN')}` : 'Quote on enquiry';
      return `- [${p.name}](${siteUrl}/product/${p.slug}) (${p.categoryName}) — ${priceText}`;
    }),
    '',
    '## Shipping, Tax & Policies',
    `- Free domestic shipping threshold: ₹${(settings.freeShippingThresholdINR ?? 2500).toLocaleString('en-IN')}`,
    `- [Shipping Policy](${siteUrl}/shipping-policy)`,
    `- [Returns & Refund Policy](${siteUrl}/returns-policy)`,
    `- [Cancellation Policy](${siteUrl}/cancellation-policy)`,
    `- [Privacy Policy](${siteUrl}/privacy-policy)`,
    `- [Terms of Service](${siteUrl}/terms)`,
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
    lines.push('', '## Business Contact & Showroom', ...contactLines);
  }

  return new Response(`${lines.join('\n')}\n`, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
    },
  });
}
