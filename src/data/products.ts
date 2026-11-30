import { CategorySlug, Product, ProductVariant, VolumeDiscountTier } from '../types/store';
import { ASSETS } from './categories';
import { EXPANDED_MARKETPLACE_PRODUCTS } from './marketplaceProducts';

/**
 * Editable Multi-Category Marketplace Product Catalogue for MK Traders (Demo Pricing & Sample Entries).
 * 39 products across all 6 curated divisions:
 * Rice, Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware & Fittings.
 * All prices, packaging units, MOQs, stock labels, and specifications are editable prototype entries.
 */

const RICE_TIERS: VolumeDiscountTier[] = [
  { minQty: 5, percentOff: 4, label: '5+ units (4% off)' },
  { minQty: 10, percentOff: 8, label: '10+ units (8% off)' },
];

const HONEY_TIERS: VolumeDiscountTier[] = [
  { minQty: 4, percentOff: 5, label: '4+ units (5% off)' },
  { minQty: 10, percentOff: 9, label: '10+ units (9% off)' },
];

const SPICE_TIERS: VolumeDiscountTier[] = [
  { minQty: 5, percentOff: 5, label: '5+ units (5% off)' },
  { minQty: 12, percentOff: 10, label: '12+ units (10% off)' },
];

const BRASS_TIERS: VolumeDiscountTier[] = [
  { minQty: 5, percentOff: 5, label: '5+ units (5% off)' },
  { minQty: 10, percentOff: 10, label: '10+ units (10% off)' },
];

export function getApplicableVolumeDiscount(
  tiers: VolumeDiscountTier[] | undefined,
  quantity: number
): number {
  if (!tiers || tiers.length === 0) return 0;
  let best = 0;
  for (const tier of tiers) {
    if (quantity >= tier.minQty && tier.percentOff > best) {
      best = tier.percentOff;
    }
  }
  return best;
}

export function getEffectiveUnitPriceINR(variant: ProductVariant, quantity: number): {
  unitPriceINR: number;
  discountPercent: number;
  lineTotalINR: number;
} {
  const discountPercent = getApplicableVolumeDiscount(variant.volumeDiscounts, quantity);
  const unitPriceINR = Math.round(variant.priceINR * (1 - discountPercent / 100));
  return {
    unitPriceINR,
    discountPercent,
    lineTotalINR: unitPriceINR * quantity,
  };
}

type RawCoreProduct = Omit<Product, 'category'> & {
  category: CategorySlug | 'brass-utensils';
};

const CORE_PRODUCTS_RAW: RawCoreProduct[] = [
  // =========================================================================
  // 1. RICE COLLECTION (6 Bulk Varieties)
  // =========================================================================
  {
    id: 'prod-rice-1121',
    slug: 'premium-basmati-rice-1121',
    name: 'Premium Basmati Rice (1121 Extra-Long)',
    shortSubtitle: 'Slender aromatic aged grain · 25 kg bag, 50 kg bag, quintal & metric tonne',
    category: 'rice',
    categoryName: 'Rice',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '25 kg / 50 kg PP & Jute Bags · Quintal · Tonne',
    description:
      'Extra-long grain 1121 Basmati rice structured for wholesale distributors, hospitality buyers, caterers, and bulk traders. Supplied in stitched 25 kg and 50 kg sacks as well as quintal and metric tonne lots (editable demo listing).',
    highlights: [
      'Configurable bulk units: 25 kg bag, 50 kg bag, 1 Quintal (100 kg), and 1 Metric Tonne',
      'Automatic wholesale volume discounts on 5+ and 10+ unit orders',
      'Clean sortex presentation packed in moisture-resistant stitched sacks',
    ],
    images: [
      {
        src: ASSETS.riceBulk,
        alt: 'Premium Basmati rice grains pouring from woven natural jute bulk sack into dark stoneware bowl',
        caption: '50 kg & 25 kg Bulk Jute Sack Presentation',
      },
      {
        src: ASSETS.rice,
        alt: 'Sorted long slender Indian Basmati rice grains in stoneware bowl',
        caption: 'Cleaned Extra-Long Grain Detail',
      },
      {
        src: ASSETS.packaging,
        alt: 'Stitched export grain sacks and moisture-protected wholesale bags',
        caption: 'Wholesale Bag & Export Packaging',
      },
    ],
    variants: [
      {
        id: 'v-rice-1121-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg PP / Jute Bag',
        priceINR: 2850,
        sku: 'MKT-RIC-1121-25K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-1121-50kg',
        label: '50 kg Bag',
        sellingUnit: '50 kg bag',
        weightOrSize: '50 kg Export Sack',
        priceINR: 5500,
        sku: 'MKT-RIC-1121-50K',
        minOrderQty: 1,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-1121-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '2 × 50 kg Bags (100 kg)',
        priceINR: 10700,
        sku: 'MKT-RIC-1121-1Q',
        minOrderQty: 1,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-1121-1mt',
        label: '1 Metric Tonne',
        sellingUnit: 'metric tonne',
        weightOrSize: '20 × 50 kg Bags (1,000 kg)',
        priceINR: 102000,
        sku: 'MKT-RIC-1121-1MT',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 3, label: '3+ tonnes (3% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Variety', value: 'Premium 1121 Extra-Long Basmati (Editable Demo Entry)' },
      { label: 'Selling Units', value: '25 kg Bag, 50 kg Bag, 1 Quintal, 1 Metric Tonne' },
      { label: 'Sourcing Region', value: 'Northern India [Editable Origin Details]' },
      { label: 'Moisture & Broken Spec', value: '[Insert Confirmed Lot Specifications]' },
      { label: 'HS Code Reference', value: '1006.30 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: 'Available in 25 kg stitched PP or non-woven wholesale trade bags.',
      wholesaleExport: '50 kg stitched PP / Jute bags, quintal lots, or palletized metric tonne consignments.',
      shelfLifeOrCare: 'Store off floor pallets in a dry, ventilated warehouse away from humidity.',
    },
    shippingInfo: {
      domestic: 'Dispatched via pan-India road freight and regional wholesale transport.',
      international: 'FOB / CIF port quotations prepared for LCL and FCL container shipments.',
    },
    seoTitle: 'Premium Basmati Rice (25 kg / 50 kg / Tonne) Bulk Wholesale | MK Traders',
    seoDescription: 'Order Premium Basmati Rice in 25 kg bags, 50 kg sacks, quintals, and metric tonnes with listed wholesale demo pricing from MK Traders.',
  },
  {
    id: 'prod-rice-traditional',
    slug: 'traditional-basmati-rice',
    name: 'Traditional Basmati Rice',
    shortSubtitle: 'Classic fragrant heritage Basmati · 25 kg, 50 kg bags & quintal lots',
    category: 'rice',
    categoryName: 'Rice',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '25 kg / 50 kg Stitched Bags · Quintal',
    description:
      'Classic traditional Indian Basmati selected for natural fragrance and tender cooking finish across restaurants, retail repackers, and wholesale distributors (editable demo listing).',
    highlights: [
      'Classic heritage Basmati aroma suited for hospitality and grocery distributors',
      'Available in 25 kg bags, 50 kg bags, and 1 Quintal (100 kg) trade units',
      'Volume tier discounts applied automatically in cart',
    ],
    images: [
      {
        src: ASSETS.riceTraditional,
        alt: 'Traditional Basmati rice and sorted Indian rice varieties in matte stoneware bowls',
        caption: 'Traditional Basmati Grain Presentation',
      },
      {
        src: ASSETS.riceBulk,
        alt: 'Bulk Basmati rice grains pouring from woven natural jute sack',
        caption: 'Bulk Jute Sack Format',
      },
      {
        src: ASSETS.packaging,
        alt: 'Wholesale stitched grain bags and bulk packaging',
        caption: 'Wholesale Sack Packaging',
      },
    ],
    variants: [
      {
        id: 'v-rice-trad-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Stitched Bag',
        priceINR: 3100,
        sku: 'MKT-RIC-TRAD-25K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-trad-50kg',
        label: '50 kg Bag',
        sellingUnit: '50 kg bag',
        weightOrSize: '50 kg Wholesale Sack',
        priceINR: 5950,
        sku: 'MKT-RIC-TRAD-50K',
        minOrderQty: 1,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-trad-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '2 × 50 kg Sacks',
        priceINR: 11600,
        sku: 'MKT-RIC-TRAD-1Q',
        minOrderQty: 1,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Variety', value: 'Traditional Basmati Rice (Editable Demo Entry)' },
      { label: 'Selling Units', value: '25 kg Bag, 50 kg Bag, 1 Quintal' },
      { label: 'Origin', value: 'India [Editable Mill & Region]' },
      { label: 'HS Code Reference', value: '1006.30 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '25 kg moisture-protected woven trade bags.',
      wholesaleExport: '50 kg jute or woven PP sacks suitable for regional and export shipping.',
      shelfLifeOrCare: 'Keep sealed in cool, dry warehouse conditions.',
    },
    shippingInfo: {
      domestic: 'Pan-India wholesale transport and part-load freight.',
      international: 'Export freight quoted based on tonnage and destination port.',
    },
    seoTitle: 'Traditional Basmati Rice Bulk (25 kg / 50 kg / Quintal) | MK Traders',
    seoDescription: 'Buy Traditional Basmati Rice in bulk 25 kg bags, 50 kg sacks, and quintal quantities from MK Traders.',
  },
  {
    id: 'prod-rice-sona',
    slug: 'sona-masoori-rice',
    name: 'Sona Masoori Rice',
    shortSubtitle: 'Lightweight medium-grain everyday rice · 25 kg, 50 kg & quintal supply',
    category: 'rice',
    categoryName: 'Rice',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '25 kg / 50 kg Bags · Quintal · Metric Tonne',
    description:
      'Cleanly milled Sona Masoori medium-grain raw rice suited for supermarkets, regional foodservice chains, institutional canteens, and wholesale traders (editable demo listing).',
    highlights: [
      'High-demand lightweight medium-grain Indian variety for bulk distribution',
      'Offered in 25 kg bags, 50 kg sacks, quintals, and metric tonne lots',
      'Consistent clean grain sorting and protective woven bag packaging',
    ],
    images: [
      {
        src: ASSETS.riceTraditional,
        alt: 'Pearly white Sona Masoori medium-grain Indian rice in handcrafted stoneware bowl',
        caption: 'Sorted Sona Masoori Grain',
        cropClass: 'object-left',
      },
      {
        src: ASSETS.rice,
        alt: 'Indian white rice grains beside dried paddy stalks',
        caption: 'Milled Grain Uniformity',
      },
      {
        src: ASSETS.packaging,
        alt: 'Stitched wholesale sacks and trade packaging',
        caption: 'Bulk Bag Formats',
      },
    ],
    variants: [
      {
        id: 'v-rice-sona-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Woven PP Bag',
        priceINR: 1550,
        sku: 'MKT-RIC-SONA-25K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-sona-50kg',
        label: '50 kg Bag',
        sellingUnit: '50 kg bag',
        weightOrSize: '50 kg Trade Sack',
        priceINR: 2950,
        sku: 'MKT-RIC-SONA-50K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-sona-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '2 × 50 kg Sacks',
        priceINR: 5750,
        sku: 'MKT-RIC-SONA-1Q',
        minOrderQty: 1,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-sona-1mt',
        label: '1 Metric Tonne',
        sellingUnit: 'metric tonne',
        weightOrSize: '20 × 50 kg Sacks (1,000 kg)',
        priceINR: 55000,
        sku: 'MKT-RIC-SONA-1MT',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 3, label: '3+ tonnes (3% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Variety', value: 'Sona Masoori Medium-Grain Rice (Editable Demo Entry)' },
      { label: 'Selling Units', value: '25 kg Bag, 50 kg Bag, 1 Quintal, 1 Metric Tonne' },
      { label: 'Sourcing Region', value: 'Southern India [Editable]' },
      { label: 'HS Code Reference', value: '1006.30 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '25 kg woven polypropylene or laminated wholesale bags.',
      wholesaleExport: '50 kg stitched sacks prepared for bulk truckload or container transport.',
      shelfLifeOrCare: 'Store in a cool, dry facility away from moisture.',
    },
    shippingInfo: {
      domestic: 'Dispatched via road freight across Indian states.',
      international: 'Export shipments quoted based on tonnage and destination port.',
    },
    seoTitle: 'Sona Masoori Rice Wholesale (25 kg / 50 kg / Tonne) | MK Traders',
    seoDescription: 'Order Sona Masoori Rice in 25 kg bags, 50 kg sacks, quintals, and metric tonnes from MK Traders.',
  },
  {
    id: 'prod-rice-kolam',
    slug: 'kolam-raw-rice-bulk',
    name: 'Kolam Rice (Wada / Steam Grade)',
    shortSubtitle: 'Soft-cooking short-slender grain · 25 kg, 50 kg & quintal sacks',
    category: 'rice',
    categoryName: 'Rice',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '25 kg / 50 kg Woven Bags · Quintal',
    description:
      'Popular Kolam short-slender Indian rice variety favored by grocery wholesalers, regional distributors, and catering kitchens for its soft texture and everyday versatility (editable demo listing).',
    highlights: [
      'Cleanly milled Kolam grain suited for high-turnover wholesale grocery trade',
      'Configurable 25 kg bag, 50 kg bag, and quintal bulk packaging',
      'Volume tier savings on 5+ and 10+ unit bulk orders',
    ],
    images: [
      {
        src: ASSETS.rice,
        alt: 'Clean milled Indian Kolam white rice grains in ceramic stoneware bowl',
        caption: 'Milled Kolam Rice Presentation',
      },
      {
        src: ASSETS.riceTraditional,
        alt: 'Two bowls of Indian medium and slender rice grains on pale stone',
        caption: 'Grain Profile Comparison',
      },
      {
        src: ASSETS.packaging,
        alt: 'Bulk grain bags and export sacks',
        caption: 'Wholesale Bagging Options',
      },
    ],
    variants: [
      {
        id: 'v-rice-kol-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Stitched Bag',
        priceINR: 1750,
        sku: 'MKT-RIC-KOL-25K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-kol-50kg',
        label: '50 kg Bag',
        sellingUnit: '50 kg bag',
        weightOrSize: '50 kg Wholesale Sack',
        priceINR: 3350,
        sku: 'MKT-RIC-KOL-50K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-kol-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '2 × 50 kg Sacks',
        priceINR: 6500,
        sku: 'MKT-RIC-KOL-1Q',
        minOrderQty: 1,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Variety', value: 'Kolam Rice (Editable Demo Entry)' },
      { label: 'Selling Units', value: '25 kg Bag, 50 kg Bag, 1 Quintal' },
      { label: 'Grain Profile', value: 'Short-Slender Everyday White Grain' },
      { label: 'HS Code Reference', value: '1006.30 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '25 kg trade bags for retail shopkeepers and restaurants.',
      wholesaleExport: '50 kg stitched PP bags for wholesale trade and bulk consolidation.',
      shelfLifeOrCare: 'Store dry off ground pallets.',
    },
    shippingInfo: {
      domestic: 'Nationwide surface freight and regional wholesale transport.',
      international: 'Export freight quoted on enquiry.',
    },
    seoTitle: 'Kolam Rice Bulk Wholesale (25 kg / 50 kg / Quintal) | MK Traders',
    seoDescription: 'Purchase Kolam Rice in bulk 25 kg bags, 50 kg sacks, and quintals with listed wholesale demo prices from MK Traders.',
  },
  {
    id: 'prod-rice-sella',
    slug: 'golden-sella-parboiled-basmati-rice',
    name: 'Golden Sella Parboiled Basmati Rice',
    shortSubtitle: 'Firm parboiled golden grain · Catering & international bulk sacks',
    category: 'rice',
    categoryName: 'Rice',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '25 kg / 50 kg Sacks · Metric Tonne',
    description:
      'Golden Sella parboiled Basmati rice engineered for commercial biryani catering, institutional foodservice, and export markets requiring firm grain integrity during extended cooking (editable demo listing).',
    highlights: [
      'Firm golden parboiled grain resists breakage in high-volume catering',
      'Available in 25 kg bag, 50 kg sack, and 1 Metric Tonne bulk orders',
      'Built-in quantity tier pricing for multi-bag wholesale purchases',
    ],
    images: [
      {
        src: ASSETS.riceBulk,
        alt: 'Golden Sella Basmati rice flowing from stitched woven jute trade sack',
        caption: 'Bulk Jute Sack Presentation',
      },
      {
        src: ASSETS.rice,
        alt: 'Parboiled Indian Basmati grains in stoneware bowl',
        caption: 'Parboiled Grain Detail',
      },
      {
        src: ASSETS.packaging,
        alt: 'Export kraft and woven bulk sacks',
        caption: 'Export Packaging Format',
      },
    ],
    variants: [
      {
        id: 'v-rice-sella-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Woven Sack',
        priceINR: 2550,
        sku: 'MKT-RIC-SELA-25K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-sella-50kg',
        label: '50 kg Bag',
        sellingUnit: '50 kg bag',
        weightOrSize: '50 kg Export Sack',
        priceINR: 4900,
        sku: 'MKT-RIC-SELA-50K',
        minOrderQty: 1,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-sella-1mt',
        label: '1 Metric Tonne',
        sellingUnit: 'metric tonne',
        weightOrSize: '20 × 50 kg Sacks (1,000 kg)',
        priceINR: 94000,
        sku: 'MKT-RIC-SELA-1MT',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 3, label: '3+ tonnes (3% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Variety', value: 'Golden Sella Parboiled Basmati (Editable Demo Entry)' },
      { label: 'Selling Units', value: '25 kg Bag, 50 kg Bag, 1 Metric Tonne' },
      { label: 'Processing', value: 'Paddy Parboiled & Sortex Cleaned' },
      { label: 'HS Code Reference', value: '1006.30 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '25 kg catering sacks for hospitality kitchens.',
      wholesaleExport: '50 kg stitched PP or jute export bags for container loading.',
      shelfLifeOrCare: 'Keep dry in ambient warehouse storage.',
    },
    shippingInfo: {
      domestic: 'Regional truck transport and pan-India road freight.',
      international: 'FOB / CIF port quotations available on enquiry.',
    },
    seoTitle: 'Golden Sella Parboiled Basmati Rice Bulk Wholesale | MK Traders',
    seoDescription: 'Order Golden Sella Parboiled Basmati Rice in 25 kg bags, 50 kg sacks, and metric tonnes from MK Traders.',
  },
  {
    id: 'prod-rice-nonbasmati',
    slug: 'non-basmati-parboiled-steam-rice',
    name: 'Non-Basmati Commercial Rice (PR-11 / IR-64)',
    shortSubtitle: 'High-volume everyday non-Basmati · 50 kg sacks, quintals & metric tonnes',
    category: 'rice',
    categoryName: 'Rice',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Bulk Lot Supply (Demo)',
    packagingSummary: '50 kg Bag · Quintal · Metric Tonne',
    description:
      'Economical, cleanly milled non-Basmati commercial rice (PR-11 / IR-64 profile) structured for institutional buyers, wholesale traders, food processors, and bulk exporters (editable demo listing).',
    highlights: [
      'Competitive bulk commodity pricing across 50 kg sacks, quintals, and metric tonnes',
      'Clean sortex presentation prepared for domestic and international wholesale trade',
      'Configurable stenciling and private-label bagging on container volumes',
    ],
    images: [
      {
        src: ASSETS.riceTraditional,
        alt: 'Non-Basmati white Indian rice grains in stoneware bowls on travertine',
        caption: 'Non-Basmati Milled Grain',
        cropClass: 'object-right',
      },
      {
        src: ASSETS.riceBulk,
        alt: 'Bulk Indian rice pouring from stitched jute sack',
        caption: '50 kg Wholesale Sack Supply',
      },
      {
        src: ASSETS.packaging,
        alt: 'Wholesale export grain packaging',
        caption: 'Export-Ready Bulk Bags',
      },
    ],
    variants: [
      {
        id: 'v-rice-nb-50kg',
        label: '50 kg Bag',
        sellingUnit: '50 kg bag',
        weightOrSize: '50 kg PP Sack',
        priceINR: 2350,
        sku: 'MKT-RIC-NB-50K',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-nb-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '2 × 50 kg Sacks',
        priceINR: 4550,
        sku: 'MKT-RIC-NB-1Q',
        minOrderQty: 2,
        volumeDiscounts: RICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-rice-nb-1mt',
        label: '1 Metric Tonne',
        sellingUnit: 'metric tonne',
        weightOrSize: '20 × 50 kg Sacks (1,000 kg)',
        priceINR: 43500,
        sku: 'MKT-RIC-NB-1MT',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 5, percentOff: 4, label: '5+ tonnes (4% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Variety', value: 'Non-Basmati Commercial Rice (PR-11 / IR-64 Editable Spec)' },
      { label: 'Selling Units', value: '50 kg Bag, 1 Quintal, 1 Metric Tonne' },
      { label: 'Target Buyers', value: 'Wholesalers, Institutions & Commodity Importers' },
      { label: 'HS Code Reference', value: '1006.30 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '50 kg woven polypropylene wholesale bags.',
      wholesaleExport: '50 kg stitched PP export sacks or 1 MT jumbo bulk bags on enquiry.',
      shelfLifeOrCare: 'Store in cool, dry warehouse conditions.',
    },
    shippingInfo: {
      domestic: 'Full-truckload and part-load freight across India.',
      international: 'FOB / CIF bulk export rates quoted per port.',
    },
    seoTitle: 'Non-Basmati Rice Bulk Supply (50 kg / Quintal / Tonne) | MK Traders',
    seoDescription: 'Source Non-Basmati PR-11 / IR-64 rice in 50 kg sacks, quintals, and metric tonnes with listed demo pricing from MK Traders.',
  },

  // =========================================================================
  // 2. HONEY COLLECTION (6 Bulk Varieties)
  // =========================================================================
  {
    id: 'prod-honey-raw',
    slug: 'raw-natural-honey-bulk',
    name: 'Raw Natural Honey',
    shortSubtitle: 'Unprocessed golden floral harvest · 5 kg, 25 kg container & 50 kg drum',
    category: 'honey',
    categoryName: 'Honey',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg Container · 25 kg Container · 50 kg Drum',
    description:
      'Pure, gently strained raw Indian honey supplied in food-grade 5 kg pails, 25 kg wholesale containers, and 50 kg sealed trade drums for packers, food manufacturers, bakeries, and distributors (editable demo listing).',
    highlights: [
      'Food-grade sealed bulk containers: 5 kg pail, 25 kg bucket, and 50 kg drum',
      'Automatic wholesale volume discounts on 4+ and 10+ unit orders',
      'Gently filtered to retain natural amber hue and floral aroma',
    ],
    images: [
      {
        src: ASSETS.honeyDrip,
        alt: 'Luminous golden amber raw Indian honey falling from wooden dipper into clear glass jar',
        caption: 'Raw Golden Amber Flow & Clarity',
      },
      {
        src: ASSETS.honey,
        alt: 'Natural golden Indian honey jars with raw honeycomb on stone surface',
        caption: 'Natural Harvest Texture',
      },
      {
        src: ASSETS.packaging,
        alt: 'Sealed commercial food-grade jars and trade containers',
        caption: 'Food-Grade Bulk Containers',
      },
    ],
    variants: [
      {
        id: 'v-hny-raw-5kg',
        label: '5 kg Container',
        sellingUnit: '5 kg container',
        weightOrSize: '5 kg Food-Grade HDPE Pail',
        priceINR: 1850,
        sku: 'MKT-HNY-RAW-5K',
        minOrderQty: 2,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-raw-25kg',
        label: '25 kg Container',
        sellingUnit: '25 kg container',
        weightOrSize: '25 kg Sealed Trade Bucket',
        priceINR: 8250,
        sku: 'MKT-HNY-RAW-25K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-raw-50kg',
        label: '50 kg Drum',
        sellingUnit: '50 kg drum',
        weightOrSize: '50 kg Lined Export Drum',
        priceINR: 15800,
        sku: 'MKT-HNY-RAW-50K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Honey Type', value: 'Raw Natural Indian Honey (Editable Demo Entry)' },
      { label: 'Selling Units', value: '5 kg Container, 25 kg Container, 50 kg Drum' },
      { label: 'Processing', value: 'Minimally Filtered [Insert Verified Lab Spec]' },
      { label: 'HS Code Reference', value: '0409.00 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg tamper-evident food-grade HDPE containers for foodservice and small packers.',
      wholesaleExport: '25 kg heavy-duty buckets and 50 kg epoxy-lined steel or HDPE drums.',
      shelfLifeOrCare: 'Store sealed at ambient temperature. Natural crystallization softens gently in warm water.',
    },
    shippingInfo: {
      domestic: 'Leak-protected palletized road transport across India.',
      international: 'Export drum freight and buyer-requested test reports arranged per order.',
    },
    seoTitle: 'Raw Natural Honey Bulk (5 kg / 25 kg / 50 kg Drum) | MK Traders',
    seoDescription: 'Buy Raw Natural Indian Honey in 5 kg containers, 25 kg buckets, and 50 kg drums with listed wholesale demo prices from MK Traders.',
  },
  {
    id: 'prod-honey-multiflora',
    slug: 'multifloral-honey-bulk',
    name: 'Multifloral Honey',
    shortSubtitle: 'Balanced seasonal multi-blossom honey · 5 kg, 25 kg & 50 kg bulk',
    category: 'honey',
    categoryName: 'Honey',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg Container · 25 kg Container · 50 kg Drum',
    description:
      'Versatile amber multifloral honey sourced across seasonal Indian blossoms. Designed for private-label honey brands, foodservice kitchens, wellness brands, and wholesale distributors (editable demo listing).',
    highlights: [
      'Balanced floral sweetness suited for retail repacking and culinary manufacturing',
      'Supplied in 5 kg pails, 25 kg containers, and 50 kg wholesale drums',
      'Volume discounts automatically calculated for multi-container orders',
    ],
    images: [
      {
        src: ASSETS.honey,
        alt: 'Golden amber multifloral honey jars beside honeycomb on warm stone',
        caption: 'Golden Multifloral Clarity',
      },
      {
        src: ASSETS.honeyDrip,
        alt: 'Backlit golden honey flowing smoothly from dipper',
        caption: 'Smooth Flowing Viscosity',
      },
      {
        src: ASSETS.packaging,
        alt: 'Commercial trade containers and export jars',
        caption: 'Wholesale Container Formats',
      },
    ],
    variants: [
      {
        id: 'v-hny-mfl-5kg',
        label: '5 kg Container',
        sellingUnit: '5 kg container',
        weightOrSize: '5 kg Food-Grade Pail',
        priceINR: 1750,
        sku: 'MKT-HNY-MFL-5K',
        minOrderQty: 2,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-mfl-25kg',
        label: '25 kg Container',
        sellingUnit: '25 kg container',
        weightOrSize: '25 kg Sealed Bucket',
        priceINR: 7900,
        sku: 'MKT-HNY-MFL-25K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-mfl-50kg',
        label: '50 kg Drum',
        sellingUnit: '50 kg drum',
        weightOrSize: '50 kg Trade Drum',
        priceINR: 15200,
        sku: 'MKT-HNY-MFL-50K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Floral Source', value: 'Seasonal Multiflora Blossoms (Editable Demo Entry)' },
      { label: 'Selling Units', value: '5 kg Container, 25 kg Container, 50 kg Drum' },
      { label: 'HS Code Reference', value: '0409.00 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg food-grade HDPE containers.',
      wholesaleExport: '25 kg sealed buckets and 50 kg drums; 300 kg steel export drums quoted on request.',
      shelfLifeOrCare: 'Keep tightly sealed at room temperature.',
    },
    shippingInfo: {
      domestic: 'Dispatched via road freight across India.',
      international: 'Export drum freight quoted per port.',
    },
    seoTitle: 'Multifloral Honey Bulk Wholesale (5 kg / 25 kg / 50 kg) | MK Traders',
    seoDescription: 'Order Multifloral Indian Honey in 5 kg containers, 25 kg buckets, and 50 kg drums from MK Traders.',
  },
  {
    id: 'prod-honey-forest',
    slug: 'forest-wild-honey-bulk',
    name: 'Forest Honey (Dark Amber Reserve)',
    shortSubtitle: 'Rich dark wild-forest flora honey · 5 kg, 25 kg & 50 kg drums',
    category: 'honey',
    categoryName: 'Honey',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg Container · 25 kg Container · 50 kg Drum',
    description:
      'Deep, robust amber forest honey prized by specialty wellness brands, herbal formulators, and gourmet packers seeking rich botanical depth in wholesale containers (editable demo listing).',
    highlights: [
      'Deep amber color and bold natural wildflower aroma',
      'Available in 5 kg pails, 25 kg buckets, and 50 kg trade drums',
      'Automatic wholesale savings on multi-unit orders',
    ],
    images: [
      {
        src: ASSETS.honeyHimalayan,
        alt: 'Dark amber Indian forest honey in glass jar beside raw honeycomb on dark walnut',
        caption: 'Deep Amber Forest Honey Profile',
      },
      {
        src: ASSETS.honeyDrip,
        alt: 'Warm golden amber honey falling from wooden dipper',
        caption: 'Thick Natural Viscosity',
      },
      {
        src: ASSETS.packaging,
        alt: 'Wholesale export packaging containers',
        caption: 'Bulk Trade Containers',
      },
    ],
    variants: [
      {
        id: 'v-hny-for-5kg',
        label: '5 kg Container',
        sellingUnit: '5 kg container',
        weightOrSize: '5 kg Food-Grade Pail',
        priceINR: 2250,
        sku: 'MKT-HNY-FOR-5K',
        minOrderQty: 2,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-for-25kg',
        label: '25 kg Container',
        sellingUnit: '25 kg container',
        weightOrSize: '25 kg Sealed Bucket',
        priceINR: 10200,
        sku: 'MKT-HNY-FOR-25K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-for-50kg',
        label: '50 kg Drum',
        sellingUnit: '50 kg drum',
        weightOrSize: '50 kg Trade Drum',
        priceINR: 19600,
        sku: 'MKT-HNY-FOR-50K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Floral Source', value: 'Wild Forest Flora (Editable Demo Entry)' },
      { label: 'Color', value: 'Deep Rich Amber' },
      { label: 'Selling Units', value: '5 kg Container, 25 kg Container, 50 kg Drum' },
    ],
    packagingInfo: {
      retail: '5 kg tamper-evident pails.',
      wholesaleExport: '25 kg containers and 50 kg drums prepared for wholesale & export dispatch.',
      shelfLifeOrCare: 'Store in cool, dry ambient conditions.',
    },
    shippingInfo: {
      domestic: 'Pan-India wholesale parcel and palletized transport.',
      international: 'Export freight quoted on enquiry.',
    },
    seoTitle: 'Forest Honey Bulk Wholesale (5 kg / 25 kg / 50 kg Drum) | MK Traders',
    seoDescription: 'Source dark amber Forest Honey in 5 kg, 25 kg, and 50 kg bulk containers from MK Traders.',
  },
  {
    id: 'prod-honey-mustard',
    slug: 'mustard-blossom-honey-bulk',
    name: 'Mustard Blossom Honey',
    shortSubtitle: 'Creamy golden winter harvest · 5 kg, 25 kg & 100 kg bulk kg lots',
    category: 'honey',
    categoryName: 'Honey',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg Container · 25 kg Container · 100 kg Bulk Lot',
    description:
      'Mild, naturally creaming winter mustard blossom honey favored across bakeries, confectionery manufacturers, ayurvedic processors, and bulk wholesalers (editable demo listing).',
    highlights: [
      'Soft golden profile ideal for food manufacturing and commercial bakeries',
      'Offered in 5 kg pails, 25 kg buckets, and 100 kg bulk kg allocations',
      'Competitive bulk wholesale pricing with quantity tier discounts',
    ],
    images: [
      {
        src: ASSETS.honey,
        alt: 'Golden Indian mustard blossom honey jars with honeycomb',
        caption: 'Light Golden Mustard Harvest',
        cropClass: 'object-left',
      },
      {
        src: ASSETS.honeyDrip,
        alt: 'Smooth amber honey dripping into glass vessel',
        caption: 'Honey Clarity & Body',
      },
      {
        src: ASSETS.packaging,
        alt: 'Food-grade wholesale packaging',
        caption: 'Bulk Trade Packing',
      },
    ],
    variants: [
      {
        id: 'v-hny-mus-5kg',
        label: '5 kg Container',
        sellingUnit: '5 kg container',
        weightOrSize: '5 kg Food-Grade Pail',
        priceINR: 1550,
        sku: 'MKT-HNY-MUS-5K',
        minOrderQty: 2,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-mus-25kg',
        label: '25 kg Container',
        sellingUnit: '25 kg container',
        weightOrSize: '25 kg Sealed Bucket',
        priceINR: 7100,
        sku: 'MKT-HNY-MUS-25K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-mus-100kg',
        label: '100 kg Bulk Lot',
        sellingUnit: '100 kg bulk lot',
        weightOrSize: '2 × 50 kg Drums (100 kg)',
        priceINR: 26800,
        sku: 'MKT-HNY-MUS-100K',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 5, label: '300+ kg (5% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Floral Source', value: 'Winter Mustard Blossom (Editable Demo Entry)' },
      { label: 'Texture', value: 'Mild, Naturally Creaming / Crystallizing' },
      { label: 'Selling Units', value: '5 kg Container, 25 kg Container, 100 kg Bulk Lot' },
    ],
    packagingInfo: {
      retail: '5 kg food-grade sealed pails.',
      wholesaleExport: '25 kg buckets and 50 kg drums shipped in 100 kg+ bulk allocations.',
      shelfLifeOrCare: 'Store sealed away from direct heat.',
    },
    shippingInfo: {
      domestic: 'Dispatched nationwide via wholesale road freight.',
      international: 'Export shipments quoted per port.',
    },
    seoTitle: 'Mustard Honey Bulk Supply (5 kg / 25 kg / 100 kg) | MK Traders',
    seoDescription: 'Order Mustard Blossom Honey in 5 kg, 25 kg, and 100 kg bulk quantities from MK Traders.',
  },
  {
    id: 'prod-honey-acacia',
    slug: 'acacia-honey-bulk',
    name: 'Acacia Honey (Light Amber)',
    shortSubtitle: 'Pale slow-crystallizing floral honey · 5 kg, 25 kg & 50 kg drum',
    category: 'honey',
    categoryName: 'Honey',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Seasonal Bulk Allocation (Demo)',
    packagingSummary: '5 kg Container · 25 kg Container · 50 kg Drum',
    description:
      'Delicate pale-gold Acacia honey prized by gourmet brands, specialty hospitality groups, and overseas honey importers for its smooth liquid clarity and gentle sweetness (editable demo listing).',
    highlights: [
      'Pale luminous clarity and refined mild floral flavor',
      'Slow-crystallizing liquid profile suited for gourmet bottling',
      'Supplied in 5 kg pails, 25 kg buckets, and 50 kg drums',
    ],
    images: [
      {
        src: ASSETS.honeyDrip,
        alt: 'Pale golden Acacia honey dripping gracefully from wooden dipper',
        caption: 'Luminous Light-Amber Clarity',
      },
      {
        src: ASSETS.honey,
        alt: 'Clear jars of pale golden Acacia honey on travertine',
        caption: 'Bottle-Ready Clarity',
      },
      {
        src: ASSETS.packaging,
        alt: 'Commercial jars and bulk containers',
        caption: 'Export Packing',
      },
    ],
    variants: [
      {
        id: 'v-hny-aca-5kg',
        label: '5 kg Container',
        sellingUnit: '5 kg container',
        weightOrSize: '5 kg Food-Grade Pail',
        priceINR: 2650,
        sku: 'MKT-HNY-ACA-5K',
        minOrderQty: 2,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-aca-25kg',
        label: '25 kg Container',
        sellingUnit: '25 kg container',
        weightOrSize: '25 kg Sealed Bucket',
        priceINR: 12400,
        sku: 'MKT-HNY-ACA-25K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-aca-50kg',
        label: '50 kg Drum',
        sellingUnit: '50 kg drum',
        weightOrSize: '50 kg Lined Drum',
        priceINR: 23800,
        sku: 'MKT-HNY-ACA-50K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Floral Source', value: 'Acacia Blossom (Editable Demo Entry)' },
      { label: 'Color', value: 'Pale Light Amber' },
      { label: 'Selling Units', value: '5 kg Container, 25 kg Container, 50 kg Drum' },
    ],
    packagingInfo: {
      retail: '5 kg sealed HDPE pails.',
      wholesaleExport: '25 kg buckets and 50 kg export drums.',
      shelfLifeOrCare: 'Store tightly sealed at ambient room temperature.',
    },
    shippingInfo: {
      domestic: 'Insured wholesale courier and road freight across India.',
      international: 'Export freight quoted individually.',
    },
    seoTitle: 'Acacia Honey Bulk Wholesale (5 kg / 25 kg / 50 kg) | MK Traders',
    seoDescription: 'Buy pale Acacia Honey in 5 kg, 25 kg, and 50 kg wholesale containers from MK Traders.',
  },
  {
    id: 'prod-honey-eucalyptus',
    slug: 'eucalyptus-honey-bulk',
    name: 'Eucalyptus Blossom Honey',
    shortSubtitle: 'Warm herbal amber honey · 5 kg, 25 kg container & 50 kg drum',
    category: 'honey',
    categoryName: 'Honey',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg Container · 25 kg Container · 50 kg Drum',
    description:
      'Medium-amber Eucalyptus honey featuring warm herbal notes suited for wellness brands, beverage blenders, foodservice kitchens, and wholesale buyers (editable demo listing).',
    highlights: [
      'Distinctive subtle herbal warmth with smooth medium-amber body',
      'Available in 5 kg containers, 25 kg buckets, and 50 kg trade drums',
      'Tiered volume discounts automatically applied on multi-unit orders',
    ],
    images: [
      {
        src: ASSETS.honeyHimalayan,
        alt: 'Medium-amber Eucalyptus blossom honey in apothecary jar beside honeycomb',
        caption: 'Herbal Amber Harvest',
      },
      {
        src: ASSETS.honey,
        alt: 'Golden honey jars with wooden dipper',
        caption: 'Wholesale Harvest Profile',
      },
      {
        src: ASSETS.packaging,
        alt: 'Bulk food-grade packaging',
        caption: 'Sealed Trade Containers',
      },
    ],
    variants: [
      {
        id: 'v-hny-euc-5kg',
        label: '5 kg Container',
        sellingUnit: '5 kg container',
        weightOrSize: '5 kg Food-Grade Pail',
        priceINR: 1900,
        sku: 'MKT-HNY-EUC-5K',
        minOrderQty: 2,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-euc-25kg',
        label: '25 kg Container',
        sellingUnit: '25 kg container',
        weightOrSize: '25 kg Sealed Bucket',
        priceINR: 8600,
        sku: 'MKT-HNY-EUC-25K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-hny-euc-50kg',
        label: '50 kg Drum',
        sellingUnit: '50 kg drum',
        weightOrSize: '50 kg Trade Drum',
        priceINR: 16500,
        sku: 'MKT-HNY-EUC-50K',
        minOrderQty: 1,
        volumeDiscounts: HONEY_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Floral Source', value: 'Eucalyptus Blossom (Editable Demo Entry)' },
      { label: 'Flavor Notes', value: 'Warm Herbal, Moderately Sweet' },
      { label: 'Selling Units', value: '5 kg Container, 25 kg Container, 50 kg Drum' },
    ],
    packagingInfo: {
      retail: '5 kg tamper-evident pails.',
      wholesaleExport: '25 kg buckets and 50 kg drums.',
      shelfLifeOrCare: 'Keep cool and dry away from sunlight.',
    },
    shippingInfo: {
      domestic: 'Pan-India wholesale transport.',
      international: 'Export freight quoted on enquiry.',
    },
    seoTitle: 'Eucalyptus Honey Bulk Supply (5 kg / 25 kg / 50 kg) | MK Traders',
    seoDescription: 'Order Eucalyptus Blossom Honey in 5 kg containers, 25 kg buckets, and 50 kg drums from MK Traders.',
  },

  // =========================================================================
  // 3. SPICES & MASALA COLLECTION (6 Bulk Varieties)
  // =========================================================================
  {
    id: 'prod-spice-turmeric',
    slug: 'turmeric-powder-bulk',
    name: 'Turmeric Powder (Haldi)',
    shortSubtitle: 'Finely milled golden turmeric · 5 kg, 10 kg, 25 kg bag & quintal',
    category: 'spices-masala',
    categoryName: 'Spices & Masala',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg · 10 kg · 25 kg Poly-Lined Bags · Quintal',
    description:
      'Vibrant finely ground Indian turmeric powder packed in inner poly-lined multi-wall bags to protect natural golden color and earthy aroma for spice packers, caterers, and wholesale traders (editable demo listing).',
    highlights: [
      'Bulk formats: 5 kg bag, 10 kg bag, 25 kg export kraft bag, and 1 Quintal',
      'Moisture-barrier poly-lined packing preserving volatile aroma oils',
      'Automatic wholesale volume discounts on 5+ and 12+ bags',
    ],
    images: [
      {
        src: ASSETS.spicesTerracotta,
        alt: 'Golden Indian turmeric powder with whole spices on terracotta slab',
        caption: 'Vibrant Ground Turmeric Presentation',
      },
      {
        src: ASSETS.spices,
        alt: 'Finely milled golden turmeric beside whole spices',
        caption: 'Color & Fine Mesh Detail',
        cropClass: 'object-left',
      },
      {
        src: ASSETS.packaging,
        alt: 'Barrier kraft bags and commercial spice canisters',
        caption: 'Poly-Lined Wholesale Bags',
      },
    ],
    variants: [
      {
        id: 'v-spc-tur-5kg',
        label: '5 kg Bag',
        sellingUnit: '5 kg bag',
        weightOrSize: '5 kg Barrier Pouch',
        priceINR: 1350,
        sku: 'MKT-SPC-TUR-5K',
        minOrderQty: 2,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-tur-10kg',
        label: '10 kg Bag',
        sellingUnit: '10 kg bag',
        weightOrSize: '10 kg Poly-Lined Bag',
        priceINR: 2550,
        sku: 'MKT-SPC-TUR-10K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-tur-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Multi-Wall Export Bag',
        priceINR: 6100,
        sku: 'MKT-SPC-TUR-25K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-tur-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '4 × 25 kg Bags (100 kg)',
        priceINR: 23400,
        sku: 'MKT-SPC-TUR-1Q',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 4, label: '3+ quintals (4% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Spice Form', value: 'Finely Ground Turmeric Powder (Editable Demo Entry)' },
      { label: 'Selling Units', value: '5 kg Bag, 10 kg Bag, 25 kg Bag, 1 Quintal' },
      { label: 'Curcumin Spec', value: '[Insert Confirmed Lot Curcumin %]' },
      { label: 'HS Code Reference', value: '0910.30 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg and 10 kg foil/poly-lined catering packs.',
      wholesaleExport: '25 kg poly-lined multi-wall kraft bags or PP export sacks.',
      shelfLifeOrCare: 'Store sealed in a cool, dark, dry warehouse.',
    },
    shippingInfo: {
      domestic: 'Dispatched via pan-India surface transport and parcel freight.',
      international: 'Export freight quoted on enquiry.',
    },
    seoTitle: 'Turmeric Powder Bulk Wholesale (5 kg / 10 kg / 25 kg / Quintal) | MK Traders',
    seoDescription: 'Order Indian Turmeric Powder in 5 kg, 10 kg, 25 kg bags, and quintals with listed wholesale demo pricing from MK Traders.',
  },
  {
    id: 'prod-spice-chilli',
    slug: 'red-chilli-powder-bulk',
    name: 'Red Chilli Powder (Kashmiri & Teja Grades)',
    shortSubtitle: 'Deep crimson ground chilli · 5 kg, 10 kg, 25 kg bag & quintal',
    category: 'spices-masala',
    categoryName: 'Spices & Masala',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg · 10 kg · 25 kg Poly-Lined Bags · Quintal',
    description:
      'Richly colored Indian red chilli powder milled from sun-dried whole pods for masala blenders, hospitality kitchens, grocery distributors, and global spice buyers (editable demo listing).',
    highlights: [
      'Deep natural crimson hue packed in light-shielded barrier bags',
      'Configurable 5 kg, 10 kg, 25 kg bags, and 1 Quintal wholesale units',
      'Volume tier pricing for bulk buyers and spice packers',
    ],
    images: [
      {
        src: ASSETS.spicesKashmiri,
        alt: 'Vibrant crimson Kashmiri whole red chillies and ground red chilli powder in hammered brass bowls',
        caption: 'Whole Pods & Ground Chilli Detail',
      },
      {
        src: ASSETS.spicesTerracotta,
        alt: 'Ground Indian spices on warm terracotta slab',
        caption: 'Ground Spice Color Profile',
      },
      {
        src: ASSETS.packaging,
        alt: 'Multi-wall wholesale spice packaging',
        caption: 'Moisture-Barrier Bulk Bags',
      },
    ],
    variants: [
      {
        id: 'v-spc-chl-5kg',
        label: '5 kg Bag',
        sellingUnit: '5 kg bag',
        weightOrSize: '5 kg Barrier Pouch',
        priceINR: 1850,
        sku: 'MKT-SPC-CHL-5K',
        minOrderQty: 2,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-chl-10kg',
        label: '10 kg Bag',
        sellingUnit: '10 kg bag',
        weightOrSize: '10 kg Poly-Lined Bag',
        priceINR: 3500,
        sku: 'MKT-SPC-CHL-10K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-chl-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Multi-Wall Export Bag',
        priceINR: 8400,
        sku: 'MKT-SPC-CHL-25K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-chl-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '4 × 25 kg Bags (100 kg)',
        priceINR: 32200,
        sku: 'MKT-SPC-CHL-1Q',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 4, label: '3+ quintals (4% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Spice Form', value: 'Ground Red Chilli Powder (Editable Demo Entry)' },
      { label: 'Selling Units', value: '5 kg Bag, 10 kg Bag, 25 kg Bag, 1 Quintal' },
      { label: 'ASTA / SHU Spec', value: '[Insert Confirmed Color & Heat Spec]' },
      { label: 'HS Code Reference', value: '0904.22 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg and 10 kg inner-lined catering packs.',
      wholesaleExport: '25 kg multi-wall kraft bags with food-grade inner poly liner.',
      shelfLifeOrCare: 'Keep cool, dark, and tightly sealed.',
    },
    shippingInfo: {
      domestic: 'Pan-India wholesale parcel and surface transport.',
      international: 'Export shipments quoted on enquiry.',
    },
    seoTitle: 'Red Chilli Powder Bulk Wholesale (5 kg / 10 kg / 25 kg) | MK Traders',
    seoDescription: 'Buy Indian Red Chilli Powder in 5 kg, 10 kg, 25 kg bags, and quintals from MK Traders.',
  },
  {
    id: 'prod-spice-coriander',
    slug: 'coriander-powder-bulk',
    name: 'Coriander Powder (Dhania)',
    shortSubtitle: 'Fresh-milled aromatic coriander · 5 kg, 10 kg, 25 kg & quintal',
    category: 'spices-masala',
    categoryName: 'Spices & Masala',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg · 10 kg · 25 kg Bags · Quintal',
    description:
      'Fragrant ground Indian coriander powder milled from cleaned whole coriander seeds for curry blenders, commercial kitchens, and bulk food distributors (editable demo listing).',
    highlights: [
      'Fresh citrusy-earthy aroma retained via low-heat grinding',
      'Available in 5 kg, 10 kg, 25 kg bags, and 1 Quintal wholesale lots',
      'Automatic volume savings on 5+ and 12+ units',
    ],
    images: [
      {
        src: ASSETS.spices,
        alt: 'Aromatic ground Indian spices and masala blends with brass spoon',
        caption: 'Freshly Milled Spice Profile',
      },
      {
        src: ASSETS.spicesTerracotta,
        alt: 'Indian ground spices and whole seeds on terracotta',
        caption: 'Whole Seed & Powder Texture',
      },
      {
        src: ASSETS.packaging,
        alt: 'Bulk multi-wall kraft bags',
        caption: 'Wholesale Packing',
      },
    ],
    variants: [
      {
        id: 'v-spc-cor-5kg',
        label: '5 kg Bag',
        sellingUnit: '5 kg bag',
        weightOrSize: '5 kg Barrier Pouch',
        priceINR: 1050,
        sku: 'MKT-SPC-COR-5K',
        minOrderQty: 2,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-cor-10kg',
        label: '10 kg Bag',
        sellingUnit: '10 kg bag',
        weightOrSize: '10 kg Poly-Lined Bag',
        priceINR: 1980,
        sku: 'MKT-SPC-COR-10K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-cor-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Export Kraft Bag',
        priceINR: 4750,
        sku: 'MKT-SPC-COR-25K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-cor-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '4 × 25 kg Bags (100 kg)',
        priceINR: 18200,
        sku: 'MKT-SPC-COR-1Q',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 4, label: '3+ quintals (4% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Spice Form', value: 'Ground Coriander Powder (Editable Demo Entry)' },
      { label: 'Selling Units', value: '5 kg Bag, 10 kg Bag, 25 kg Bag, 1 Quintal' },
      { label: 'HS Code Reference', value: '0909.22 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg and 10 kg catering bags.',
      wholesaleExport: '25 kg poly-lined multi-wall export bags.',
      shelfLifeOrCare: 'Store tightly sealed in cool, dry storage.',
    },
    shippingInfo: {
      domestic: 'Dispatched via road transport across India.',
      international: 'Export freight quoted on enquiry.',
    },
    seoTitle: 'Coriander Powder Bulk Wholesale (5 kg / 10 kg / 25 kg) | MK Traders',
    seoDescription: 'Order Indian Coriander Powder in 5 kg, 10 kg, 25 kg bags, and quintals from MK Traders.',
  },
  {
    id: 'prod-spice-cumin',
    slug: 'cumin-seeds-jeera-bulk',
    name: 'Whole Cumin Seeds (Jeera)',
    shortSubtitle: 'Machine-cleaned whole jeera · 5 kg, 10 kg, 25 kg bag & quintal',
    category: 'spices-masala',
    categoryName: 'Spices & Masala',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg · 10 kg · 25 kg Bags · Quintal',
    description:
      'Machine-cleaned whole Indian cumin seeds offering warm aromatic oils for spice grinders, wholesale grocery suppliers, and international spice importers (editable demo listing).',
    highlights: [
      'Cleaned whole seeds retaining natural essential oil potency during transit',
      'Offered in 5 kg, 10 kg, 25 kg sacks, and 1 Quintal wholesale units',
      'Volume tier discounts applied automatically in shopping cart',
    ],
    images: [
      {
        src: ASSETS.spicesTerracotta,
        alt: 'Whole Indian cumin seeds and aromatic spices arranged on terracotta stone',
        caption: 'Cleaned Whole Cumin Seeds',
        cropClass: 'object-right',
      },
      {
        src: ASSETS.spices,
        alt: 'Whole and ground Indian spices on travertine',
        caption: 'Whole Seed Purity View',
      },
      {
        src: ASSETS.packaging,
        alt: 'Wholesale export grain and spice bags',
        caption: '25 kg Export Sacks',
      },
    ],
    variants: [
      {
        id: 'v-spc-cum-5kg',
        label: '5 kg Bag',
        sellingUnit: '5 kg bag',
        weightOrSize: '5 kg Sealed Trade Bag',
        priceINR: 1950,
        sku: 'MKT-SPC-CUM-5K',
        minOrderQty: 2,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-cum-10kg',
        label: '10 kg Bag',
        sellingUnit: '10 kg bag',
        weightOrSize: '10 kg Wholesale Bag',
        priceINR: 3750,
        sku: 'MKT-SPC-CUM-10K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-cum-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Export Sack',
        priceINR: 9100,
        sku: 'MKT-SPC-CUM-25K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-cum-100kg',
        label: '1 Quintal (100 kg)',
        sellingUnit: 'quintal',
        weightOrSize: '4 × 25 kg Bags (100 kg)',
        priceINR: 35000,
        sku: 'MKT-SPC-CUM-1Q',
        minOrderQty: 1,
        volumeDiscounts: [{ minQty: 3, percentOff: 4, label: '3+ quintals (4% off)' }],
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Spice Form', value: 'Whole Cumin Seeds (Machine-Cleaned Editable Spec)' },
      { label: 'Selling Units', value: '5 kg Bag, 10 kg Bag, 25 kg Bag, 1 Quintal' },
      { label: 'Purity Spec', value: '[Insert Confirmed Purity %]' },
      { label: 'HS Code Reference', value: '0909.31 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg and 10 kg moisture-sealed bags.',
      wholesaleExport: '25 kg stitched PP or multi-wall kraft bags.',
      shelfLifeOrCare: 'Store in cool, dry warehouse conditions.',
    },
    shippingInfo: {
      domestic: 'Pan-India wholesale parcel and freight dispatch.',
      international: 'FOB / CIF port quotations on request.',
    },
    seoTitle: 'Whole Cumin Seeds (Jeera) Bulk Wholesale (5 kg – Quintal) | MK Traders',
    seoDescription: 'Buy machine-cleaned whole Indian cumin seeds in 5 kg, 10 kg, 25 kg bags, and quintals from MK Traders.',
  },
  {
    id: 'prod-spice-pepper',
    slug: 'black-pepper-whole-bulk',
    name: 'Whole Black Pepper (Malabar Grade)',
    shortSubtitle: 'Bold sun-dried peppercorns · 5 kg, 10 kg & 25 kg export sacks',
    category: 'spices-masala',
    categoryName: 'Spices & Masala',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg · 10 kg · 25 kg Double-Lined Sacks',
    description:
      'Bold sun-dried whole Indian black peppercorns cleaned for commercial spice mills, foodservice buyers, and bulk wholesale supply (editable demo listing).',
    highlights: [
      'Bold cleaned peppercorns preserving natural piperine heat and woody aroma',
      'Available in 5 kg, 10 kg, and 25 kg double-lined wholesale sacks',
      'Automatic wholesale volume discounts on 5+ and 12+ bags',
    ],
    images: [
      {
        src: ASSETS.spices,
        alt: 'Whole Indian black peppercorns and star anise in stoneware bowl',
        caption: 'Bold Whole Peppercorns',
        cropClass: 'object-right',
      },
      {
        src: ASSETS.spicesTerracotta,
        alt: 'Whole black peppercorns and Indian spices on terracotta stone',
        caption: 'Cleaned Whole Spice View',
        cropClass: 'object-left',
      },
      {
        src: ASSETS.packaging,
        alt: 'Export spice packaging and kraft sacks',
        caption: 'Bulk Export Packing',
      },
    ],
    variants: [
      {
        id: 'v-spc-pep-5kg',
        label: '5 kg Bag',
        sellingUnit: '5 kg bag',
        weightOrSize: '5 kg Barrier Bag',
        priceINR: 3950,
        sku: 'MKT-SPC-PEP-5K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-pep-10kg',
        label: '10 kg Bag',
        sellingUnit: '10 kg bag',
        weightOrSize: '10 kg Wholesale Sack',
        priceINR: 7650,
        sku: 'MKT-SPC-PEP-10K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-pep-25kg',
        label: '25 kg Bag',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Double-Lined Export Sack',
        priceINR: 18500,
        sku: 'MKT-SPC-PEP-25K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Spice Form', value: 'Whole Sun-Dried Black Peppercorns (Editable Demo Entry)' },
      { label: 'Selling Units', value: '5 kg Bag, 10 kg Bag, 25 kg Bag' },
      { label: 'HS Code Reference', value: '0904.11 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg and 10 kg moisture-barrier bags.',
      wholesaleExport: '25 kg double-lined export sacks or corrugated master cartons.',
      shelfLifeOrCare: 'Keep dry and tightly sealed.',
    },
    shippingInfo: {
      domestic: 'Nationwide insured parcel and surface freight.',
      international: 'Export freight quoted per destination.',
    },
    seoTitle: 'Whole Black Pepper Bulk Wholesale (5 kg / 10 kg / 25 kg) | MK Traders',
    seoDescription: 'Order whole Malabar black peppercorns in 5 kg, 10 kg, and 25 kg bulk bags from MK Traders.',
  },
  {
    id: 'prod-spice-cardamom-cloves',
    slug: 'green-cardamom-cloves-whole-spices-bulk',
    name: 'Green Cardamom, Cloves & Whole Spices',
    shortSubtitle: 'Aromatic bold green elaichi, cloves & garam masala whole spices · 5 kg – 25 kg',
    category: 'spices-masala',
    categoryName: 'Spices & Masala',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: '5 kg Vacuum Pack · 10 kg Carton · 25 kg Bulk Bag',
    description:
      'High-aroma whole Indian spices featuring plump green cardamom pods, sun-dried cloves, cinnamon bark, and whole garam masala botanicals packed for masala blenders, tea companies, and bulk buyers (editable demo listing).',
    highlights: [
      'Aroma-locked 5 kg vacuum packs, 10 kg cartons, and 25 kg wholesale lots',
      'Ideal for spice packers, tea blenders, hospitality, and export distributors',
      'Volume tier pricing applied automatically in cart',
    ],
    images: [
      {
        src: ASSETS.spicesKashmiri,
        alt: 'Plump green cardamom pods, cinnamon quills, and whole Indian spices in hammered brass bowls',
        caption: 'Whole Green Cardamom & Spices',
      },
      {
        src: ASSETS.spices,
        alt: 'Aromatic whole spices and roasted masala blend',
        caption: 'Whole Botanical Assortment',
      },
      {
        src: ASSETS.packaging,
        alt: 'Airtight wholesale canisters and barrier bags',
        caption: 'Aroma-Lock Bulk Packing',
      },
    ],
    variants: [
      {
        id: 'v-spc-crd-5kg',
        label: '5 kg Vacuum Pack (Cardamom)',
        sellingUnit: '5 kg bag',
        weightOrSize: '5 kg Aroma-Lock Pack',
        priceINR: 9800,
        sku: 'MKT-SPC-CRD-5K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-clv-10kg',
        label: '10 kg Bag (Whole Cloves & Masala)',
        sellingUnit: '10 kg bag',
        weightOrSize: '10 kg Lined Carton / Bag',
        priceINR: 8900,
        sku: 'MKT-SPC-CLV-10K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-spc-whl-25kg',
        label: '25 kg Bag (Whole Spice Mix)',
        sellingUnit: '25 kg bag',
        weightOrSize: '25 kg Multi-Wall Export Bag',
        priceINR: 21500,
        sku: 'MKT-SPC-WHL-25K',
        minOrderQty: 1,
        volumeDiscounts: SPICE_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Contents', value: 'Green Cardamom, Whole Cloves & Whole Spices (Editable Demo)' },
      { label: 'Selling Units', value: '5 kg Pack, 10 kg Bag, 25 kg Export Bag' },
      { label: 'HS Code Reference', value: '0908.31 / 0907.10 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: '5 kg vacuum-sealed aroma-lock trade pouches.',
      wholesaleExport: '10 kg moisture-lined master cartons and 25 kg export bags.',
      shelfLifeOrCare: 'Store cool and away from direct light to preserve green pod hue.',
    },
    shippingInfo: {
      domestic: 'Insured air and surface wholesale delivery across India.',
      international: 'Export freight quoted per carton volume.',
    },
    seoTitle: 'Green Cardamom, Cloves & Whole Spices Bulk (5 kg – 25 kg) | MK Traders',
    seoDescription: 'Source whole green cardamom, cloves, and garam masala whole spices in 5 kg, 10 kg, and 25 kg bulk packs from MK Traders.',
  },

  // =========================================================================
  // 4. BRASS UTENSILS COLLECTION (6 Finished Bulk Utensil Products)
  // =========================================================================
  {
    id: 'prod-brass-thali',
    slug: 'brass-thali-wholesale',
    name: 'Solid Brass Dining Thali (30 cm)',
    shortSubtitle: 'Heavy-gauge raised-rim brass platter · Per piece, per dozen & per carton',
    category: 'brass-utensils',
    categoryName: 'Brass Utensils',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: 'Per Piece (MOQ 6) · Per Dozen (12 pcs) · Per Carton (24 pcs)',
    description:
      'Finished heavy-gauge solid brass dining thali featuring smooth rolled rims and warm brushed satin luster. Structured for restaurants, hotels, wedding caterers, gift houses, and homeware stockists (editable demo listing).',
    highlights: [
      'Finished utensil pricing clearly structured per piece, per dozen (12 pcs), and per carton (24 pcs)',
      'Individually interleaved with anti-tarnish paper inside 5-ply export cartons',
      'Automatic wholesale volume discounts on multi-dozen and multi-carton orders',
    ],
    images: [
      {
        src: ASSETS.brass,
        alt: 'Solid Indian brass dining thali platter beside hammered bowls on natural stone',
        caption: 'Finished Solid Brass Thali Platter',
        cropClass: 'object-right',
      },
      {
        src: ASSETS.brassMoody,
        alt: 'Handcrafted solid brass utensils glowing under warm directional rim light',
        caption: 'Warm Satin Brass Luster',
      },
      {
        src: ASSETS.packaging,
        alt: 'Cushioned export master cartons and protective packing',
        caption: '5-Ply Export Master Cartons',
      },
    ],
    variants: [
      {
        id: 'v-brs-thl-pc',
        label: 'Per Piece (MOQ 6 pcs)',
        sellingUnit: 'piece',
        weightOrSize: '30 cm · ~750 g / pc',
        priceINR: 1250,
        sku: 'MKT-BRS-THL-PC',
        minOrderQty: 6,
        volumeDiscounts: [
          { minQty: 12, percentOff: 6, label: '12+ pcs (6% off)' },
          { minQty: 24, percentOff: 12, label: '24+ pcs (12% off)' },
        ],
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-thl-doz',
        label: 'Per Dozen (12 Pieces)',
        sellingUnit: 'dozen (12 pcs)',
        weightOrSize: '12 Thalis · ~9.0 kg',
        priceINR: 14100,
        sku: 'MKT-BRS-THL-12',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-thl-ctn',
        label: 'Per Master Carton (24 Pieces)',
        sellingUnit: 'carton (24 pcs)',
        weightOrSize: '24 Thalis · 5-Ply Carton',
        priceINR: 26800,
        sku: 'MKT-BRS-THL-24',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Product Type', value: 'Finished Solid Brass Dining Thali (Sold by Piece / Dozen / Carton)' },
      { label: 'Diameter & Weight', value: '30 cm · Approx. 750 g per piece (Editable Spec)' },
      { label: 'Finish', value: 'Brushed Satin / Hammered Border Options' },
      { label: 'HS Code Reference', value: '7418.10 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: 'Individually wrapped in anti-tarnish paper sleeves.',
      wholesaleExport: '12-piece inner packs or 24-piece reinforced 5-ply export master cartons.',
      shelfLifeOrCare: 'Hand wash with mild soap and wipe dry promptly.',
    },
    shippingInfo: {
      domestic: 'Insured wholesale carton dispatch across India.',
      international: 'Air cargo and sea LCL export freight quoted per carton weight.',
    },
    seoTitle: 'Solid Brass Thali Wholesale (Piece / Dozen / Carton) | MK Traders',
    seoDescription: 'Order Solid Brass Dining Thalis per piece, per dozen, or per 24-piece carton with listed wholesale demo prices from MK Traders.',
  },
  {
    id: 'prod-brass-bowls',
    slug: 'brass-bowls-katori-bulk',
    name: 'Hand-Hammered Brass Bowls (Katori)',
    shortSubtitle: 'Heavy solid brass serving & dining bowls · Per set, dozen & carton',
    category: 'brass-utensils',
    categoryName: 'Brass Utensils',
    bestseller: true,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: 'Set of 6 · Per Dozen (12 pcs) · Per Carton (48 pcs)',
    description:
      'Nested hand-hammered solid brass katori and serving bowls crafted for Indian fine dining restaurants, boutique hospitality tableware programs, and homeware wholesalers (editable demo listing).',
    highlights: [
      'Available in 6-piece sets, dozen packs (12 pcs), and 48-piece master cartons',
      'Hand-hammered exterior dimpling with smooth rolled dining rim',
      'Protective foam-sleeved carton packaging for zero transit scratches',
    ],
    images: [
      {
        src: ASSETS.brassTope,
        alt: 'Nested hand-hammered solid Indian brass bowls and tope vessels on dark slate',
        caption: 'Nested Hammered Brass Bowls',
      },
      {
        src: ASSETS.brass,
        alt: 'Brass katori bowls beside dining thali on limestone',
        caption: 'Daylight Tableware View',
      },
      {
        src: ASSETS.packaging,
        alt: 'Protective cushioned wholesale cartons',
        caption: 'Export Carton Packaging',
      },
    ],
    variants: [
      {
        id: 'v-brs-bwl-set6',
        label: 'Per Set (6 Bowls)',
        sellingUnit: 'set of 6',
        weightOrSize: '6 Katori Bowls (150 ml each)',
        priceINR: 1680,
        sku: 'MKT-BRS-BWL-S6',
        minOrderQty: 2,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-bwl-doz',
        label: 'Per Dozen (12 Bowls)',
        sellingUnit: 'dozen (12 pcs)',
        weightOrSize: '12 Katori Bowls',
        priceINR: 3180,
        sku: 'MKT-BRS-BWL-12',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-bwl-ctn',
        label: 'Per Carton (48 Bowls)',
        sellingUnit: 'carton (48 pcs)',
        weightOrSize: '48 Bowls · Master Carton',
        priceINR: 11900,
        sku: 'MKT-BRS-BWL-48',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Product Type', value: 'Finished Hammered Brass Bowls (Sold by Set / Dozen / Carton)' },
      { label: 'Capacity', value: '150 ml / 200 ml Standard Dining Katori (Editable)' },
      { label: 'HS Code Reference', value: '7418.10 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: 'Sets of 6 nested with soft protective interliners.',
      wholesaleExport: '48-piece partitioned 5-ply export cartons.',
      shelfLifeOrCare: 'Hand wash and towel dry immediately.',
    },
    shippingInfo: {
      domestic: 'Insured domestic courier and bulk freight.',
      international: 'Export carton freight quoted per order.',
    },
    seoTitle: 'Hammered Brass Bowls & Katori Wholesale (Set / Dozen / Carton) | MK Traders',
    seoDescription: 'Buy handcrafted solid brass bowls in sets of 6, dozens, and 48-piece cartons from MK Traders.',
  },
  {
    id: 'prod-brass-lota',
    slug: 'brass-water-lota-bulk',
    name: 'Traditional Brass Water Lota',
    shortSubtitle: 'Seamless satin-polished brass vessel · Per piece, dozen & carton',
    category: 'brass-utensils',
    categoryName: 'Brass Utensils',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: 'Per Piece (MOQ 6) · Per Dozen (12 pcs) · Per Carton (24 pcs)',
    description:
      'Seamless spun solid brass water lota with brushed satin finish. Curated for retail utensil dealers, festive gifting distributors, temple supply, and overseas homeware stockists (editable demo listing).',
    highlights: [
      'Seamless heavy-gauge spun brass construction with flared pouring lip',
      'Sold per piece (MOQ 6), per dozen (12 pcs), or per 24-piece master carton',
      'Automatic wholesale volume savings on multi-carton orders',
    ],
    images: [
      {
        src: ASSETS.brass,
        alt: 'Traditional satin-polished brass water lota on pale travertine surface',
        caption: 'Satin-Polished Brass Lota',
        cropClass: 'object-center',
      },
      {
        src: ASSETS.brassMoody,
        alt: 'Sculptural brass water vessel glowing in warm rim light on dark slate',
        caption: 'Rim-Lit Sculptural Contour',
        cropClass: 'object-left',
      },
      {
        src: ASSETS.packaging,
        alt: 'Export-safe partitioned cartons',
        caption: 'Partitioned Carton Packing',
      },
    ],
    variants: [
      {
        id: 'v-brs-lta-pc',
        label: 'Per Piece (MOQ 6 pcs)',
        sellingUnit: 'piece',
        weightOrSize: '750 ml · ~420 g / pc',
        priceINR: 890,
        sku: 'MKT-BRS-LTA-PC',
        minOrderQty: 6,
        volumeDiscounts: [
          { minQty: 12, percentOff: 6, label: '12+ pcs (6% off)' },
          { minQty: 24, percentOff: 12, label: '24+ pcs (12% off)' },
        ],
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-lta-doz',
        label: 'Per Dozen (12 Pieces)',
        sellingUnit: 'dozen (12 pcs)',
        weightOrSize: '12 Lotas · Boxed',
        priceINR: 9950,
        sku: 'MKT-BRS-LTA-12',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-lta-ctn',
        label: 'Per Carton (24 Pieces)',
        sellingUnit: 'carton (24 pcs)',
        weightOrSize: '24 Lotas · Master Carton',
        priceINR: 18900,
        sku: 'MKT-BRS-LTA-24',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Product Type', value: 'Finished Brass Water Lota (Sold by Piece / Dozen / Carton)' },
      { label: 'Finish', value: 'Muted Brushed Satin Polish' },
      { label: 'HS Code Reference', value: '7418.10 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: 'Individual protective sleeves.',
      wholesaleExport: '12-piece and 24-piece partitioned export master cartons.',
      shelfLifeOrCare: 'Rinse and wipe dry promptly after use.',
    },
    shippingInfo: {
      domestic: 'Nationwide parcel and wholesale carton delivery.',
      international: 'Export freight quoted on enquiry.',
    },
    seoTitle: 'Brass Water Lota Wholesale (Piece / Dozen / Carton) | MK Traders',
    seoDescription: 'Order traditional satin-finished Brass Water Lotas per piece, dozen, or carton from MK Traders.',
  },
  {
    id: 'prod-brass-jugs',
    slug: 'brass-water-jugs-bulk',
    name: 'Brass Water Jugs & Pitchers (1.5 L)',
    shortSubtitle: 'Handcrafted solid brass dining pitchers · Per piece, set of 4 & carton',
    category: 'brass-utensils',
    categoryName: 'Brass Utensils',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: 'Per Piece (MOQ 4) · Set of 4 · Per Carton (12 pcs)',
    description:
      'Architectural 1.5-litre solid brass water jugs fitted with ergonomic riveted handles and hinged lids. Designed for upscale hospitality dining rooms, gift hamper curators, and retail dealers (editable demo listing).',
    highlights: [
      'Generous 1.5 L dining capacity with balanced handle ergonomics',
      'Available per piece (MOQ 4), set of 4, or 12-piece master carton',
      'Individually cushioned in rigid inner boxes inside 5-ply master cartons',
    ],
    images: [
      {
        src: ASSETS.brassMoody,
        alt: 'Handcrafted solid brass pitcher and vessel glowing on dark matte slate',
        caption: 'Handcrafted Brass Pitcher Finish',
      },
      {
        src: ASSETS.brassTope,
        alt: 'Heavy-gauge solid brass serving vessels',
        caption: 'Solid Brass Craftsmanship',
      },
      {
        src: ASSETS.packaging,
        alt: 'Protective gift and export packaging',
        caption: 'Export-Safe Inner Boxes',
      },
    ],
    variants: [
      {
        id: 'v-brs-jug-pc',
        label: 'Per Piece (MOQ 4 pcs)',
        sellingUnit: 'piece',
        weightOrSize: '1.5 L · ~880 g / pc',
        priceINR: 1750,
        sku: 'MKT-BRS-JUG-PC',
        minOrderQty: 4,
        volumeDiscounts: [
          { minQty: 8, percentOff: 6, label: '8+ pcs (6% off)' },
          { minQty: 16, percentOff: 12, label: '16+ pcs (12% off)' },
        ],
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-jug-set4',
        label: 'Per Set (4 Jugs)',
        sellingUnit: 'set of 4',
        weightOrSize: '4 × 1.5 L Pitchers',
        priceINR: 6600,
        sku: 'MKT-BRS-JUG-S4',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-jug-ctn',
        label: 'Per Carton (12 Jugs)',
        sellingUnit: 'carton (12 pcs)',
        weightOrSize: '12 Pitchers · Master Carton',
        priceINR: 18600,
        sku: 'MKT-BRS-JUG-12',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Product Type', value: 'Finished Brass Water Jug (Sold by Piece / Set / Carton)' },
      { label: 'Capacity', value: '1.5 Litre (Editable Spec)' },
      { label: 'HS Code Reference', value: '7418.10 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: 'Individually boxed in rigid corrugated inner cartons.',
      wholesaleExport: '12-piece cushioned 5-ply export master cartons.',
      shelfLifeOrCare: 'Hand wash and dry promptly to retain warm luster.',
    },
    shippingInfo: {
      domestic: 'Insured domestic parcel and surface transport.',
      international: 'Export freight quoted on enquiry.',
    },
    seoTitle: 'Brass Water Jugs & Pitchers Wholesale (Piece / Set / Carton) | MK Traders',
    seoDescription: 'Order handcrafted 1.5 L Brass Water Jugs per piece, set of 4, or 12-piece carton from MK Traders.',
  },
  {
    id: 'prod-brass-plates-glasses',
    slug: 'brass-plates-and-glasses-bulk',
    name: 'Brass Plates & Glasses Dining Range',
    shortSubtitle: 'Matched solid brass tumblers & quarter plates · Per dozen & carton',
    category: 'brass-utensils',
    categoryName: 'Brass Utensils',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: 'Set of 6 · Per Dozen (12 pcs) · Per Carton (36 pcs)',
    description:
      'Coordinated solid brass water tumblers (300 ml) and dining plates built for banquet service, heritage hotels, wedding gifts, and specialty utensil retailers (editable demo listing).',
    highlights: [
      'Matched heavy-gauge brass glasses and plates with rolled drinking/dining edges',
      'Sold in 6-piece sets, dozens (12 pcs), and 36-piece wholesale master cartons',
      'Volume discounts applied automatically in shopping cart',
    ],
    images: [
      {
        src: ASSETS.brass,
        alt: 'Polished brass plates, katori bowls, and dining vessels on natural limestone',
        caption: 'Matched Brass Dining Range',
        cropClass: 'object-left',
      },
      {
        src: ASSETS.brassTope,
        alt: 'Nested brass dining vessels and serving ware on dark slate',
        caption: 'Brushed Satin Finish',
      },
      {
        src: ASSETS.packaging,
        alt: 'Wholesale export packaging cartons',
        caption: 'Master Carton Packing',
      },
    ],
    variants: [
      {
        id: 'v-brs-gls-set6',
        label: '6 Glasses + 6 Plates Set',
        sellingUnit: '12-pc combo set',
        weightOrSize: '6 Tumblers + 6 Plates',
        priceINR: 4950,
        sku: 'MKT-BRS-GLP-S12',
        minOrderQty: 2,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-gls-doz',
        label: 'Per Dozen Brass Glasses (12 pcs)',
        sellingUnit: 'dozen (12 pcs)',
        weightOrSize: '12 × 300 ml Tumblers',
        priceINR: 4400,
        sku: 'MKT-BRS-GLS-12',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-gls-ctn',
        label: 'Per Carton (36 Glasses)',
        sellingUnit: 'carton (36 pcs)',
        weightOrSize: '36 Tumblers · Master Carton',
        priceINR: 12400,
        sku: 'MKT-BRS-GLS-36',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Product Type', value: 'Finished Brass Glasses & Plates (Sold by Set / Dozen / Carton)' },
      { label: 'Tumbler Capacity', value: '300 ml Standard Drinking Glass (Editable)' },
      { label: 'HS Code Reference', value: '7418.10 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: 'Individually sleeved inside gift or inner cartons.',
      wholesaleExport: '36-piece partitioned 5-ply export cartons.',
      shelfLifeOrCare: 'Hand wash and dry completely after rinsing.',
    },
    shippingInfo: {
      domestic: 'Nationwide insured carton dispatch.',
      international: 'Export air/sea freight quoted per carton volume.',
    },
    seoTitle: 'Brass Plates & Glasses Wholesale (Set / Dozen / Carton) | MK Traders',
    seoDescription: 'Buy solid Brass Plates and Drinking Glasses in sets, dozens, and 36-piece cartons from MK Traders.',
  },
  {
    id: 'prod-brass-utensil-sets',
    slug: 'brass-kadhai-and-utensil-sets-bulk',
    name: 'Handcrafted Brass Kadhai & Utensil Sets',
    shortSubtitle: 'Heavy-gauge hammered cookware & 5-piece sets · Per piece, set & carton',
    category: 'brass-utensils',
    categoryName: 'Brass Utensils',
    bestseller: false,
    availability: 'in_stock',
    stockStatusLabel: 'Ready for Bulk Dispatch (Demo)',
    packagingSummary: 'Per Piece (MOQ 4) · 5-Piece Set · Per Carton (10 Sets)',
    description:
      'Flagship heavy-gauge hand-hammered brass kadhai cookware and complete 5-piece dining utensil sets crafted for restaurant kitchens, wedding gift suppliers, and international homeware wholesalers (editable demo listing).',
    highlights: [
      'Available as single heavy kadhais (MOQ 4), 5-piece utensil sets, or 10-set cartons',
      'Optional traditional tin interior lining (kalai) specified on cookware lots',
      'Built-in tiered wholesale discounts for multi-set and carton orders',
    ],
    images: [
      {
        src: ASSETS.brassMoody,
        alt: 'Hand-hammered heavy solid brass kadhai gleaming under warm rim light on dark slate',
        caption: 'Heavy-Gauge Hammered Brass Kadhai',
      },
      {
        src: ASSETS.brassTope,
        alt: 'Nested solid brass tope cookware and serving bowls with teakwood ladle',
        caption: 'Cookware & Utensil Set Detail',
      },
      {
        src: ASSETS.packaging,
        alt: 'Export-grade protective master cartons',
        caption: 'Export Master Carton Packing',
      },
    ],
    variants: [
      {
        id: 'v-brs-kdh-pc',
        label: 'Brass Kadhai 26 cm (MOQ 4 pcs)',
        sellingUnit: 'piece',
        weightOrSize: '26 cm · ~1.9 kg / pc',
        priceINR: 2950,
        sku: 'MKT-BRS-KDH-PC',
        minOrderQty: 4,
        volumeDiscounts: [
          { minQty: 8, percentOff: 6, label: '8+ pcs (6% off)' },
          { minQty: 16, percentOff: 12, label: '16+ pcs (12% off)' },
        ],
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-set-5pc',
        label: '5-Piece Dining Utensil Set',
        sellingUnit: '5-piece set',
        weightOrSize: 'Thali + 3 Bowls + Glass',
        priceINR: 3150,
        sku: 'MKT-BRS-SET-5P',
        minOrderQty: 2,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
      {
        id: 'v-brs-set-ctn',
        label: 'Master Carton (10 Utensil Sets)',
        sellingUnit: 'carton (10 sets)',
        weightOrSize: '10 Complete 5-Pc Sets',
        priceINR: 28900,
        sku: 'MKT-BRS-SET-C10',
        minOrderQty: 1,
        volumeDiscounts: BRASS_TIERS,
        isBulkPack: true,
        inStock: true,
      },
    ],
    specifications: [
      { label: 'Product Type', value: 'Finished Brass Kadhai & 5-Piece Utensil Sets (Editable Demo)' },
      { label: 'Cookware Lining', value: 'Traditional Tin Lining (Kalai) Option Available' },
      { label: 'HS Code Reference', value: '7418.10 (Indicative Reference)' },
    ],
    packagingInfo: {
      retail: 'Individually boxed sets with anti-tarnish wrapping.',
      wholesaleExport: '10-set reinforced 5-ply export master cartons.',
      shelfLifeOrCare: 'Hand wash gently and dry immediately with a soft cloth.',
    },
    shippingInfo: {
      domestic: 'Insured domestic freight across India.',
      international: 'Air cargo or sea LCL export freight quoted per carton.',
    },
    seoTitle: 'Brass Kadhai & Utensil Sets Wholesale (Piece / Set / Carton) | MK Traders',
    seoDescription: 'Order handcrafted Brass Kadhai cookware and 5-piece Brass Utensil Sets per piece, per set, or per 10-set carton from MK Traders.',
  },
];

const CORE_SUBCATEGORY_MAP: Record<string, string> = {
  'prod-rice-1121': 'Basmati Rice',
  'prod-rice-traditional': 'Basmati Rice',
  'prod-rice-sona': 'Non-Basmati Rice',
  'prod-rice-kolam': 'Non-Basmati Rice',
  'prod-rice-sella': 'Parboiled & Sella',
  'prod-rice-nonbasmati': 'Non-Basmati Rice',
  'prod-honey-raw': 'Raw & Wild Forest',
  'prod-honey-multiflora': 'Floral & Himalayan',
  'prod-honey-forest': 'Raw & Wild Forest',
  'prod-honey-mustard': 'Bulk Containers',
  'prod-honey-acacia': 'Floral & Himalayan',
  'prod-honey-eucalyptus': 'Bulk Containers',
  'prod-spice-turmeric': 'Ground Spices',
  'prod-spice-chilli': 'Ground Spices',
  'prod-spice-coriander': 'Ground Spices',
  'prod-spice-cumin': 'Whole Spices',
  'prod-spice-pepper': 'Whole Spices',
  'prod-spice-cardamom-cloves': 'Blended Masala',
  'prod-brass-thali': 'Dining & Gift Sets',
  'prod-brass-bowls': 'Brass Utensils',
  'prod-brass-lota': 'Brass Utensils',
  'prod-brass-jugs': 'Brass Utensils',
  'prod-brass-plates-glasses': 'Dining & Gift Sets',
  'prod-brass-utensil-sets': 'Dining & Gift Sets',
};

const CORE_NEW_ARRIVAL_IDS = new Set([
  'prod-rice-sella',
  'prod-honey-acacia',
  'prod-spice-cardamom-cloves',
  'prod-brass-jugs',
]);

const CORE_POPULAR_IDS = new Set([
  'prod-rice-1121',
  'prod-rice-sona',
  'prod-honey-raw',
  'prod-honey-forest',
  'prod-spice-turmeric',
  'prod-spice-chilli',
  'prod-brass-thali',
  'prod-brass-utensil-sets',
]);

const CORE_COMPARE_PRICE_FACTORS: Record<string, number> = {
  'prod-rice-1121': 1.09,
  'prod-honey-raw': 1.11,
  'prod-spice-turmeric': 1.1,
  'prod-brass-thali': 1.12,
};

const NORMALIZED_CORE_PRODUCTS: Product[] = CORE_PRODUCTS_RAW.map((item) => {
  const normalizedCategory: CategorySlug =
    item.category === 'brass-utensils' ? 'copper-brass' : item.category;
  const normalizedCategoryName =
    item.category === 'brass-utensils'
      ? 'Copper & Brass Utensils'
      : item.category === 'rice'
      ? 'Rice & Grains'
      : item.categoryName;
  const compareFactor = CORE_COMPARE_PRICE_FACTORS[item.id];
  const variants = compareFactor
    ? item.variants.map((v, idx) =>
        idx === 0 && !v.compareAtPriceINR
          ? { ...v, compareAtPriceINR: Math.round((v.priceINR * compareFactor) / 10) * 10 }
          : v,
      )
    : item.variants;

  return {
    ...item,
    category: normalizedCategory,
    categoryName: normalizedCategoryName,
    subcategory: item.subcategory || CORE_SUBCATEGORY_MAP[item.id],
    isNewArrival: item.isNewArrival ?? CORE_NEW_ARRIVAL_IDS.has(item.id),
    isPopular: item.isPopular ?? CORE_POPULAR_IDS.has(item.id),
    variants,
  };
});

export const PRODUCTS: Product[] = [
  ...NORMALIZED_CORE_PRODUCTS,
  ...EXPANDED_MARKETPLACE_PRODUCTS,
].map((p) => ({
  ...p,
  enableBuyNow: p.enableBuyNow ?? true,
  enableBulkEnquiry: p.enableBulkEnquiry ?? true,
}));

const ALL_CATEGORY_ORDER: CategorySlug[] = [
  'rice',
  'honey',
  'spices-masala',
  'clothing',
  'copper-brass',
  'gate-hardware',
];

export function getProductBySlug(slug: string, sourceList: Product[] = PRODUCTS): Product | undefined {
  return sourceList.find((p) => p.slug === slug);
}

export function getProductsByCategory(
  categorySlug: string,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const normalized = categorySlug === 'brass-utensils' ? 'copper-brass' : categorySlug;
  return sourceList.filter((p) => p.category === normalized);
}

/**
 * Dynamically builds a category-balanced featured selection across ALL 6 categories
 * without allowing any single category to dominate.
 */
export function getBalancedFeaturedProducts(
  perCategory = 2,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const buckets = ALL_CATEGORY_ORDER.map((slug) => {
    const items = sourceList.filter((p) => p.category === slug);
    const prioritized = [
      ...items.filter((p) => p.bestseller),
      ...items.filter((p) => !p.bestseller),
    ];
    return prioritized.slice(0, perCategory);
  });

  const balanced: Product[] = [];
  for (let row = 0; row < perCategory; row++) {
    for (const bucket of buckets) {
      if (bucket[row]) balanced.push(bucket[row]);
    }
  }
  return balanced;
}

/**
 * Returns newly added items interleaved across all 6 marketplace categories.
 */
export function getNewArrivalProducts(
  limit = 10,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const buckets = ALL_CATEGORY_ORDER.map((slug) =>
    sourceList.filter((p) => p.category === slug && p.isNewArrival),
  );
  const interleaved: Product[] = [];
  for (let row = 0; row < 4; row++) {
    for (const bucket of buckets) {
      if (bucket[row]) interleaved.push(bucket[row]);
    }
  }
  return interleaved.slice(0, limit);
}

/**
 * Returns popular / bestselling items interleaved evenly across all 6 marketplace categories.
 */
export function getPopularProducts(
  limit = 10,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const buckets = ALL_CATEGORY_ORDER.map((slug) =>
    sourceList.filter((p) => p.category === slug && (p.isPopular || p.bestseller)),
  );
  const interleaved: Product[] = [];
  for (let row = 0; row < 4; row++) {
    for (const bucket of buckets) {
      if (bucket[row]) interleaved.push(bucket[row]);
    }
  }
  return interleaved.slice(0, limit);
}

export function getRelatedProducts(
  product: Product,
  limit = 4,
  sourceList: Product[] = PRODUCTS,
): Product[] {
  const sameCategory = sourceList.filter(
    (p) => p.category === product.category && p.id !== product.id,
  );
  const others = sourceList.filter(
    (p) => p.category !== product.category && p.bestseller,
  );
  return [...sameCategory, ...others].slice(0, limit);
}
