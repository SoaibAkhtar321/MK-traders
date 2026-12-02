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
  const salesEmail = sanitizeBusinessValue(settings.salesEmail);
  const exportEmail = sanitizeBusinessValue(settings.exportEmail);
  const phone = sanitizeBusinessValue(settings.phoneNumber);
  const address = sanitizeBusinessValue(settings.address);
  const hours = sanitizeBusinessValue(settings.businessHours);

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
  if (salesEmail) contactLines.push(`- Sales: ${salesEmail}`);
  if (exportEmail) contactLines.push(`- Exports: ${exportEmail}`);
  if (phone) contactLines.push(`- Phone: ${phone}`);
  if (address) contactLines.push(`- Address: ${address}`);
  if (hours) contactLines.push(`- Hours: ${hours}`);

  if (contactLines.length > 0) {
    lines.push('', '## Verified Business Details', ...contactLines);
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
    if (product.specifications.length > 0) {
      lines.push('- Specifications:');
      for (const spec of product.specifications) {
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
