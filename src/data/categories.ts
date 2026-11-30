import { CategoryInfo, CategorySlug } from '../types/store';

export const ASSETS = {
  hero: '/src/assets/images/hero_mk_traders_export_1795808401964.jpg',
  rice: '/src/assets/images/category_premium_rice_1795808404318.jpg',
  riceBulk: '/src/assets/images/hero_rice_bulk_b2b_1795810074775.jpg',
  riceTraditional: '/src/assets/images/rice_traditional_sona_bowls_1795811240925.jpg',
  honey: '/src/assets/images/category_natural_honey_1795808408176.jpg',
  honeyDrip: '/src/assets/images/hero_honey_drip_amber_1795810073151.jpg',
  honeyHimalayan: '/src/assets/images/honey_himalayan_comb_jar_1795811242800.jpg',
  spices: '/src/assets/images/category_indian_spices_1795808406839.jpg',
  spicesTerracotta: '/src/assets/images/hero_spices_terracotta_1795810073586.jpg',
  spicesKashmiri: '/src/assets/images/spices_kashmiri_cardamom_bowls_1795811242768.jpg',
  clothingKurtas: '/src/assets/images/category_clothing_kurtas_1795894528423.jpg',
  clothingSet: '/src/assets/images/product_clothing_ethnic_set_1795894530838.jpg',
  copperUtensils: '/src/assets/images/category_copper_utensils_1795894531352.jpg',
  brass: '/src/assets/images/category_brass_utensils_1795808407773.jpg',
  brassMoody: '/src/assets/images/hero_brass_dark_moody_1795810073274.jpg',
  brassTope: '/src/assets/images/brass_tope_serving_bowls_1795811245563.jpg',
  gateHardware: '/src/assets/images/category_gate_hardware_1795894532381.jpg',
  hardwareFittings: '/src/assets/images/product_hardware_fittings_1795894535842.jpg',
  packaging: '/src/assets/images/product_export_packaging_1795808408892.jpg',
  bannerRiceWide: '/src/assets/images/banner_rice_harvest_wide_1795814740110.jpg',
  bannerHoneyWide: '/src/assets/images/banner_honey_amber_wide_1795814739240.jpg',
  bannerSpicesWide: '/src/assets/images/banner_spices_editorial_wide_1795814740717.jpg',
  bannerBrassWide: '/src/assets/images/banner_brass_atelier_wide_1795814733563.jpg',
  bannerEssentialsWide: '/src/assets/images/banner_marketplace_essentials_1795894536395.jpg',
};

export interface CategoryVisualTheme {
  surfaceClass: string;
  tileBgClass: string;
  textClass: string;
  mutedClass: string;
  accentClass: string;
  borderClass: string;
  secondaryImage: string;
  secondaryImageAlt: string;
  indexLabel: string;
  tradeNote: string;
  varietiesSummary: string[];
}

export const CATEGORY_THEMES: Record<CategorySlug, CategoryVisualTheme> = {
  rice: {
    surfaceClass: 'bg-[#F4EFE4]',
    tileBgClass: 'bg-[#F5EFE2]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#5B6158]',
    accentClass: 'text-[#856633]',
    borderClass: 'border-[#E5DEC9]',
    secondaryImage: ASSETS.riceTraditional,
    secondaryImageAlt:
      'Sorted pearly-white Indian Sona Masoori and traditional Basmati rice grains in stoneware bowls',
    indexLabel: '01 · Rice & Grains',
    tradeNote: '1 kg–5 kg Packs · 25 kg & 50 kg Sacks · Quintal & Tonne',
    varietiesSummary: [
      '1121 Steam & Golden Sella Basmati',
      'Traditional Aged Basmati',
      'Sona Masoori Raw Rice',
      'Kolam & Parboiled Grades',
    ],
  },
  honey: {
    surfaceClass: 'bg-[#FBF5E8]',
    tileBgClass: 'bg-[#FAF0D7]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#5B6158]',
    accentClass: 'text-[#96651A]',
    borderClass: 'border-[#EADBB8]',
    secondaryImage: ASSETS.honeyHimalayan,
    secondaryImageAlt:
      'Dark amber Himalayan wildflower honey jar beside raw golden honeycomb on walnut wood',
    indexLabel: '02 · Natural Honey',
    tradeNote: '1 kg Jars · 5 kg & 25 kg Containers · Bulk Drums',
    varietiesSummary: [
      'Raw Natural Floral Honey',
      'Wild Forest & Multiflora Honey',
      'Himalayan & Acacia Varieties',
      'Eucalyptus & Bulk Drum Supply',
    ],
  },
  'spices-masala': {
    surfaceClass: 'bg-[#FAF0EA]',
    tileBgClass: 'bg-[#F8E7DD]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#5C4B42]',
    accentClass: 'text-[#9E4528]',
    borderClass: 'border-[#EBD4C6]',
    secondaryImage: ASSETS.spicesKashmiri,
    secondaryImageAlt:
      'Whole crimson Kashmiri red chillies, green cardamom pods, cinnamon quills, and ground masala in hammered brass bowls',
    indexLabel: '03 · Spices & Masala',
    tradeNote: '1 kg Packs · 5 kg, 10 kg & 25 kg Trade Bags',
    varietiesSummary: [
      'Turmeric & Red Chilli Powders',
      'Coriander & Cumin Whole / Ground',
      'Malabar Black Peppercorns',
      'Aromatic Garam Masala Blends',
    ],
  },
  clothing: {
    surfaceClass: 'bg-[#EFF4F0]',
    tileBgClass: 'bg-[#E9F1EB]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#515A52]',
    accentClass: 'text-[#173F32]',
    borderClass: 'border-[#D4E2D8]',
    secondaryImage: ASSETS.clothingSet,
    secondaryImageAlt:
      'Folded indigo striped cotton shirt, embroidered ivory cotton kurta, and woven stole on neutral linen',
    indexLabel: '04 · Clothing',
    tradeNote: 'Sizes S–XXL · Multiple Colours · Single & Wholesale Packs',
    varietiesSummary: [
      'Handloom Cotton Kurtas',
      'Everyday Linen & Cotton Shirts',
      'Embroidered Festive Kurta Sets',
      'Woven Stoles & Ethnic Packs',
    ],
  },
  'copper-brass': {
    surfaceClass: 'bg-[#F6EFE6]',
    tileBgClass: 'bg-[#F3E7D8]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#5C5349]',
    accentClass: 'text-[#8C5A2B]',
    borderClass: 'border-[#E6D5BE]',
    secondaryImage: ASSETS.brassTope,
    secondaryImageAlt:
      'Nested handcrafted solid Indian brass pots and bowls alongside hammered copperware on dark slate',
    indexLabel: '05 · Copper & Brass Utensils',
    tradeNote: 'Single Piece · Dining & Gift Sets · Dozens & Cartons',
    varietiesSummary: [
      'Pure Hammered Copper Jugs & Bottles',
      'Copper Tumblers & Serving Bowls',
      'Solid Brass Dining Thalis & Kadhais',
      'Brass Handis, Lotas & Puja Sets',
    ],
  },
  'gate-hardware': {
    surfaceClass: 'bg-[#EEF1EE]',
    tileBgClass: 'bg-[#E6ECE7]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#51564E]',
    accentClass: 'text-[#173F32]',
    borderClass: 'border-[#D4DDD6]',
    secondaryImage: ASSETS.hardwareFittings,
    secondaryImageAlt:
      'Forged iron gate kundi slide latch, brushed steel door hinges, heavy metal L-angles, and tower bolts on stone',
    indexLabel: '06 · Gate Hardware & Fittings',
    tradeNote: 'Piece, Pair & Set · Dozen Packs · Contractor Cartons',
    varietiesSummary: [
      'Forged Gate Kundi & Slide Latches',
      'Structural Metal L-Angles & Brackets',
      'Heavy-Duty Gate & Door Hinges',
      'Solid Iron Tower Bolts & Hasps',
    ],
  },
};

export const CATEGORIES: CategoryInfo[] = [
  {
    slug: 'rice',
    name: 'Rice & Grains',
    shortName: 'Rice & Grains',
    tagline:
      'Basmati, Golden Sella, Sona Masoori, Kolam, and Parboiled rice in everyday home packs as well as 25 kg, 50 kg, quintal, and tonne bulk sacks.',
    subcategories: ['Basmati Rice', 'Non-Basmati Rice', 'Parboiled & Sella'],
    heroImage: ASSETS.riceBulk,
    heroImageAlt:
      'Extra-long aged Indian Basmati rice grains pouring from a stitched natural jute sack into a dark stoneware bowl',
    introHeading: 'Indian Rice for Households, Retailers & Bulk Buyers',
    introParagraph:
      'Explore editable demo listings across Basmati and everyday non-Basmati rice varieties with clear per-pack pricing and automatic multi-unit volume discounts.',
    sourcingFocus: [
      'Multiple grain grades including 1121 Basmati, Traditional Basmati, Sona Masoori, Kolam, and Parboiled varieties',
      'Flexible pack sizes spanning household sacks to 25 kg, 50 kg, and quintal wholesale units',
      'Direct online checkout with automatic bulk tier pricing in your shopping cart',
    ],
    exportFormats:
      'Retail packs, 25 kg stitched bags, 50 kg PP / jute sacks, 100 kg quintal units, and palletized lots.',
    seoTitle: 'Rice – Basmati, Sona Masoori & Bulk Rice Online | MK Traders',
    seoDescription:
      'Shop Basmati, Golden Sella, Sona Masoori, Kolam, and Parboiled rice online in retail and bulk packs from MK Traders.',
    seoContentHeading: 'Curated Indian Rice Varieties for Home & Wholesale Supply',
    seoContentBody: [
      'MK Traders brings together popular Indian long-grain Basmati and everyday regional rice varieties in clear packaging formats suited to households, restaurants, and bulk traders.',
      'Choose your preferred pack size directly on any product page or request tailored pricing for pallet and container orders.',
    ],
  },
  {
    slug: 'honey',
    name: 'Honey',
    shortName: 'Honey',
    tagline:
      'Raw Natural, Wild Forest, Multiflora, Himalayan, Acacia, and Eucalyptus honey in everyday jars, 5 kg containers, 25 kg pails, and 50 kg drums.',
    subcategories: ['Raw & Wild Forest', 'Floral & Himalayan', 'Bulk Containers'],
    heroImage: ASSETS.honeyDrip,
    heroImageAlt:
      'Luminous golden amber Indian honey pouring from a carved olive-wood dipper into a clear glass jar in warm backlit light',
    introHeading: 'Natural Indian Honey in Retail Jars & Bulk Containers',
    introParagraph:
      'Discover seasonal Indian floral honey varieties offered in household jars as well as commercial 5 kg pails, 25 kg containers, and 50 kg wholesale drums.',
    sourcingFocus: [
      'Distinct floral profiles including Raw Multiflora, Wild Forest, Himalayan, Acacia, and Eucalyptus honey',
      'Sealed retail jars alongside tamper-evident food-grade HDPE bulk containers and export drums',
      'Transparent listed pricing with automatic cart discounts on multi-unit orders',
    ],
    exportFormats:
      '1 kg jars, 5 kg food-grade containers, 25 kg bulk pails, and 50 kg wholesale drums.',
    seoTitle: 'Natural Honey – Raw, Wild Forest & Bulk Honey | MK Traders',
    seoDescription:
      'Shop raw multiflora, wild forest, Himalayan, acacia, and eucalyptus honey in retail jars and bulk containers at MK Traders.',
    seoContentHeading: 'Pure Seasonal Honey for Everyday Kitchens & Trade Buyers',
    seoContentBody: [
      'Honey lots naturally vary in amber tone and aroma depending on flora and season. Natural crystallization is a normal characteristic of minimally processed honey.',
      'Order individual containers directly online or connect with our bulk desk for recurring commercial requirements.',
    ],
  },
  {
    slug: 'spices-masala',
    name: 'Spices & Masala',
    shortName: 'Spices & Masala',
    tagline:
      'Whole spices, ground turmeric, Kashmiri red chilli, coriander, cumin, Malabar black pepper, and garam masala in retail & trade bags.',
    subcategories: ['Ground Spices', 'Whole Spices', 'Blended Masala'],
    heroImage: ASSETS.spicesTerracotta,
    heroImageAlt:
      'Authentic whole and ground Indian spices—turmeric, Kashmiri chilli, green cardamom, Malabar black pepper, and cinnamon—on aged terracotta stone',
    introHeading: 'Whole Spices, Ground Powders & Aromatic Masala Blends',
    introParagraph:
      'Shop cleaned whole spices and freshly milled masala powders available in convenient kitchen packs as well as 5 kg, 10 kg, and 25 kg moisture-barrier bags.',
    sourcingFocus: [
      'Cleaned whole seeds and peppercorns alongside fine-milled turmeric, chilli, coriander, and blended garam masala',
      'Moisture-barrier sealed packs designed to protect natural aroma and colour in storage and transit',
      'Direct retail ordering plus automatic volume savings for kitchens, grocers, and distributors',
    ],
    exportFormats:
      '500 g / 1 kg retail pouches, 5 kg trade bags, 10 kg poly-lined sacks, and 25 kg multi-wall export bags.',
    seoTitle: 'Spices & Masala – Whole Spices, Turmeric & Chilli | MK Traders',
    seoDescription:
      'Buy whole Indian spices, ground turmeric, red chilli, coriander, cumin, black pepper, and garam masala in retail and bulk packs at MK Traders.',
    seoContentHeading: 'Authentic Indian Spices for Home Kitchens & Commercial Trade',
    seoContentBody: [
      'Careful cleaning, sieving, and moisture-barrier packaging help preserve the essential oils and vibrant culinary character of Indian spices.',
      'Browse single packs for everyday cooking or select multi-kilogram sacks with tiered wholesale pricing.',
    ],
  },
  {
    slug: 'clothing',
    name: 'Clothing',
    shortName: 'Clothing',
    tagline:
      'Breathable cotton kurtas, tailored linen & casual shirts, embroidered festive sets, and woven stoles in multiple sizes, colours, and bulk packs.',
    subcategories: ['Kurtas & Ethnic', 'Casual Shirts', 'Stoles & Sets'],
    heroImage: ASSETS.clothingKurtas,
    heroImageAlt:
      'Folded and hung Indian handloom cotton kurtas and tailored linen shirts in ivory, sage green, terracotta, and navy tones',
    introHeading: 'Everyday & Ethnic Indian Clothing in Multiple Sizes & Colours',
    introParagraph:
      'Browse curated handloom cotton kurtas, breathable casual shirts, embroidered ethnic sets, and woven stoles—available for single-piece retail shopping and wholesale packs.',
    sourcingFocus: [
      'Comfortable cotton and linen silhouettes across everyday casual wear and festive Indian ethnic styles',
      'Multiple sizes (S to XXL) and curated earthy colour variants selectable on every product page',
      'Single-piece retail purchasing plus assorted multi-piece bundle pricing for boutique stockists',
    ],
    exportFormats:
      'Individual poly-wrapped retail garments, festive gift sets, and assorted size-run wholesale bundles (6 or 12 pcs).',
    seoTitle: 'Clothing – Cotton Kurtas, Casual Shirts & Ethnic Sets | MK Traders',
    seoDescription:
      'Shop breathable cotton kurtas, casual shirts, ethnic sets, and woven stoles in sizes S–XXL with retail and bulk pack options at MK Traders.',
    seoContentHeading: 'Curated Everyday Apparel & Ethnic Wear at MK Traders',
    seoContentBody: [
      'Our clothing category focuses on wearable, versatile garments crafted in breathable cotton and woven textiles suited to year-round Indian climates.',
      'Select your preferred size and colour on any product listing for single-piece delivery, or choose wholesale size-run bundles for store restocking.',
    ],
  },
  {
    slug: 'copper-brass',
    name: 'Copper & Brass Utensils',
    shortName: 'Copper & Brass',
    tagline:
      'Pure hammered copper water jugs, bottles, tumblers, and heavy-gauge solid brass thalis, kadhais, bowls, and serving sets.',
    subcategories: ['Copper Utensils', 'Brass Utensils', 'Dining & Gift Sets'],
    heroImage: ASSETS.copperUtensils,
    heroImageAlt:
      'Hand-hammered Indian pure copper water jug, tumblers, copper bottle, and brushed brass serving bowl on dark charcoal slate',
    introHeading: 'Traditional Copper & Brass Utensils for Homes, Gifting & Hospitality',
    introParagraph:
      'Shop handcrafted pure copper drinkware and heavy-gauge solid brass cookware, plates, bowls, thalis, and serving sets—individually or in wholesale dozens and cartons.',
    sourcingFocus: [
      'Pure hammered copper water jugs, bottles, and tumblers paired with solid brass thalis, kadhais, handis, and serving bowls',
      'Protective individual inner wrapping and 5-ply export cartons for safe domestic and international transit',
      'Order single pieces, boxed dining sets, wholesale dozens, or hospitality cartons online',
    ],
    exportFormats:
      'Single pieces, boxed family/gift sets, wholesale dozens (12 units), and 5-ply cushioned master cartons.',
    seoTitle: 'Copper & Brass Utensils – Jugs, Bottles, Thalis & Bowls | MK Traders',
    seoDescription:
      'Shop pure hammered copper water jugs, bottles, glasses, and heavy-gauge solid brass thalis, kadhais, and bowls online at MK Traders.',
    seoContentHeading: 'Traditional Indian Copperware & Solid Brass Utensils',
    seoContentBody: [
      'Copper and brass utensils remain timeless fixtures in Indian dining rooms, wellness routines, gifting, and boutique hospitality.',
      'Every product in our Copper & Brass division includes clear care guidelines and flexible single-piece or wholesale pack pricing.',
    ],
  },
  {
    slug: 'gate-hardware',
    name: 'Gate Hardware & Fittings',
    shortName: 'Gate Hardware',
    tagline:
      'Heavy-duty gate kundi & slide latches, structural metal L-angles, welded gate hinges, iron tower bolts, and padlock hasps.',
    subcategories: ['Gate Kundi & Latches', 'Metal Angles & Brackets', 'Hinges & Bolts'],
    heroImage: ASSETS.gateHardware,
    heroImageAlt:
      'Heavy-duty forged iron gate kundi slide latch, galvanized steel L-angle brackets, welded gate hinges, and solid steel tower bolt on concrete',
    introHeading: 'Heavy-Duty Gate Hardware, Angles, Latches & Metal Fittings',
    introParagraph:
      'Order durable gate kundis, structural metal L-angles, welded and butt hinges, tower bolts, and gate latches—priced clearly per piece, per pair, or per contractor box.',
    sourcingFocus: [
      'Forged iron and galvanized steel hardware built for residential gates, doors, fabrication shops, and hardware dealers',
      'Includes gate kundi latches, structural metal angles, heavy butt hinges, stainless door hinges, and slide tower bolts',
      'Order single pieces and pairs for home repairs or multi-unit trade boxes with automatic volume discounts',
    ],
    exportFormats:
      'Single fittings & pairs, contractor packs (10–20 pcs), and bulk hardware dealer master boxes.',
    seoTitle: 'Gate Hardware & Metal Fittings – Kundi, Angles, Hinges | MK Traders',
    seoDescription:
      'Buy heavy-duty gate kundi latches, metal L-angles, welded gate hinges, tower bolts, and hardware fittings online at MK Traders.',
    seoContentHeading: 'Dependable Gate Hardware & Metal Fittings for Home & Trade',
    seoContentBody: [
      'From residential main gates and wooden doors to fabrication workshops, MK Traders supplies essential metal fittings with straightforward dimensions and pack options.',
      'Purchase individual latches, angles, and hinge pairs directly, or scale up to trade boxes for automatic bulk discounts.',
    ],
  },
];

export function getCategoryBySlug(slug: string): CategoryInfo | undefined {
  // Preserve compatibility with legacy /category/brass-utensils URL
  if (slug === 'brass-utensils') {
    return CATEGORIES.find((c) => c.slug === 'copper-brass');
  }
  return CATEGORIES.find((c) => c.slug === (slug as CategorySlug));
}
