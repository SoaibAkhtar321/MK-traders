import type { CategorySlug } from '../types/store';

export type CategoryAttributeFieldType = 'text' | 'select' | 'multiselect' | 'number' | 'boolean';

export interface CategoryAttributeField {
  key: string;
  label: string;
  type: CategoryAttributeFieldType;
  placeholder?: string;
  options?: string[];
  unit?: string;
  filterable?: boolean;
  required?: boolean;
  helpText?: string;
}

export interface CategoryAttributeSchema {
  category: CategorySlug;
  title: string;
  description: string;
  fields: CategoryAttributeField[];
}

export const CATEGORY_ATTRIBUTE_SCHEMAS: Record<CategorySlug, CategoryAttributeSchema> = {
  rice: {
    category: 'rice',
    title: 'Rice & Grains Attributes',
    description: 'Grain specifications, aging, packaging format, and trade unit details.',
    fields: [
      {
        key: 'grainType',
        label: 'Grain / Rice Variety',
        type: 'select',
        options: [
          '1121 Steam Basmati',
          '1121 Golden Sella',
          '1121 White Sella',
          '1509 Steam Basmati',
          'Sharbati',
          'Parmal / PR-11',
          'Sona Masoori',
          'Non-Basmati Long Grain',
        ],
        filterable: true,
      },
      {
        key: 'agingMonths',
        label: 'Aging Duration',
        type: 'select',
        options: ['New Crop', '6–12 Months Aged', '12–18 Months Aged', '18–24 Months Aged', '24+ Months Extra Aged'],
        filterable: true,
      },
      {
        key: 'grainLengthMm',
        label: 'Avg. Raw Grain Length (mm)',
        type: 'text',
        placeholder: 'e.g., 8.30 mm – 8.40 mm',
      },
      {
        key: 'packagingType',
        label: 'Packaging Type',
        type: 'select',
        options: ['Zip-Lock Pouch', 'Non-Woven Bag', 'BOPP Laminated Bag', 'PP Woven Sack', 'Jute / Gunny Bag'],
        filterable: true,
      },
      {
        key: 'originRegion',
        label: 'Origin / Sourcing Belt',
        type: 'text',
        placeholder: 'e.g., Uttar Pradesh / Haryana / Punjab Belt',
      },
      {
        key: 'brokenPercent',
        label: 'Max Broken %',
        type: 'text',
        placeholder: 'e.g., Under 1% / Under 2%',
      },
      {
        key: 'exportGrade',
        label: 'Export Grade Suitable',
        type: 'boolean',
      },
    ],
  },
  honey: {
    category: 'honey',
    title: 'Natural Honey Attributes',
    description: 'Floral source, processing method, container type, and purity details.',
    fields: [
      {
        key: 'floralSource',
        label: 'Floral Source',
        type: 'select',
        options: [
          'Multi-Flora',
          'Forest / Wildflower',
          'Mustard Flora',
          'Litchi Flora',
          'Eucalyptus Flora',
          'Acacia / Kashmir White',
          'Sidr / Berry Flora',
          'Ajwain Flora',
        ],
        filterable: true,
      },
      {
        key: 'processingType',
        label: 'Processing Type',
        type: 'select',
        options: ['Raw & Unfiltered', 'Cold-Extracted', 'Single-Filtered Natural', 'NMR Lab-Tested Grade'],
        filterable: true,
      },
      {
        key: 'containerType',
        label: 'Container / Packaging',
        type: 'select',
        options: ['Food-Grade Glass Jar', 'PET Squeeze Bottle', 'HDPE Bulk Jerry Can', 'Food-Grade Steel Drum'],
        filterable: true,
      },
      {
        key: 'moistureContent',
        label: 'Moisture Content',
        type: 'text',
        placeholder: 'e.g., Below 20%',
      },
      {
        key: 'shelfLife',
        label: 'Shelf Life',
        type: 'text',
        placeholder: 'e.g., 24 Months',
      },
      {
        key: 'fssaiCompliant',
        label: 'FSSAI Quality Standard',
        type: 'boolean',
      },
    ],
  },
  'spices-masala': {
    category: 'spices-masala',
    title: 'Spices & Masala Attributes',
    description: 'Form, grind profile, spice heat/aroma, and packaging barrier details.',
    fields: [
      {
        key: 'spiceForm',
        label: 'Spice Form',
        type: 'select',
        options: ['Whole Spice', 'Fine Ground Powder', 'Coarse Crushed / Flakes', 'Blended Masala'],
        filterable: true,
      },
      {
        key: 'packagingType',
        label: 'Packaging Format',
        type: 'select',
        options: ['Stand-Up Barrier Pouch', 'Vacuum Foil Pack', 'PET Spice Jar', 'Bulk Kraft / PP Bag'],
        filterable: true,
      },
      {
        key: 'aromaOrHeatLevel',
        label: 'Heat / Aroma Profile',
        type: 'select',
        options: ['Mild & Aromatic', 'Medium Balanced', 'Bold & Pungent', 'Extra Hot'],
        filterable: true,
      },
      {
        key: 'originRegion',
        label: 'Sourcing Origin',
        type: 'text',
        placeholder: 'e.g., Guntur / Unjha / Rampur / Kerala',
      },
      {
        key: 'shelfLife',
        label: 'Shelf Life',
        type: 'text',
        placeholder: 'e.g., 12 Months',
      },
      {
        key: 'noAddedColor',
        label: 'No Artificial Colour / Preservatives',
        type: 'boolean',
      },
    ],
  },
  clothing: {
    category: 'clothing',
    title: 'Clothing & Textiles Attributes',
    description: 'Fabric composition, weave, sizes, fit, and care specifications.',
    fields: [
      {
        key: 'fabric',
        label: 'Fabric Material',
        type: 'select',
        options: [
          '100% Cotton',
          'Handloom Khadi Cotton',
          'Cotton-Linen Blend',
          'Cotton-Silk Blend',
          'Rayon / Viscose',
          'Woollen / Winter Blend',
        ],
        filterable: true,
      },
      {
        key: 'garmentType',
        label: 'Garment / Textile Type',
        type: 'select',
        options: ['Kurta', 'Kurta-Pyjama Set', 'Ethnic Suit Set', 'Unstitched Fabric', 'Stole / Dupatta', 'Home Textile'],
        filterable: true,
      },
      {
        key: 'fitType',
        label: 'Fit / Cut',
        type: 'select',
        options: ['Regular Fit', 'Straight Fit', 'Relaxed / Comfort Fit', 'Tailored Fit', 'Free Size'],
        filterable: true,
      },
      {
        key: 'availableSizes',
        label: 'Available Sizes',
        type: 'multiselect',
        options: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', 'Free Size'],
        filterable: true,
      },
      {
        key: 'patternOrWork',
        label: 'Pattern / Embroidery',
        type: 'text',
        placeholder: 'e.g., Chikankari / Zari Border / Solid Weave',
      },
      {
        key: 'washCare',
        label: 'Wash Care',
        type: 'text',
        placeholder: 'e.g., Gentle cold wash separately',
      },
    ],
  },
  'copper-brass': {
    category: 'copper-brass',
    title: 'Copper & Brass Utensils Attributes',
    description: 'Metal purity, finish, gauge/thickness, capacity, and food-safety metadata.',
    fields: [
      {
        key: 'metalType',
        label: 'Metal Type',
        type: 'select',
        options: ['Pure Copper (99%+)', 'Pure Brass (Pital)', 'Copper-Brass Combination', 'Tin-Lined Brass (Kalai)'],
        filterable: true,
      },
      {
        key: 'finish',
        label: 'Surface Finish',
        type: 'select',
        options: ['Hammered', 'Mirror Polish', 'Matte Antique', 'Meenakari / Printed', 'Brushed Satin'],
        filterable: true,
      },
      {
        key: 'capacityOrDimensions',
        label: 'Capacity / Dimensions',
        type: 'text',
        placeholder: 'e.g., 1000 ml / 10 inch diameter',
      },
      {
        key: 'gaugeOrWeight',
        label: 'Gauge / Approx. Weight',
        type: 'text',
        placeholder: 'e.g., Heavy Gauge 20G / 450 g',
      },
      {
        key: 'usageType',
        label: 'Primary Usage',
        type: 'select',
        options: ['Drinking & Storage', 'Cooking & Serving', 'Pooja & Ritual', 'Hotel / HoReCa & Gifting'],
        filterable: true,
      },
      {
        key: 'foodGrade',
        label: 'Food-Grade Uncoated Interior',
        type: 'boolean',
      },
    ],
  },
  'gate-hardware': {
    category: 'gate-hardware',
    title: 'Gate Hardware & Fittings Attributes',
    description: 'Material grade, finish, load rating, mounting dimensions, and pack format.',
    fields: [
      {
        key: 'materialGrade',
        label: 'Material / Alloy Grade',
        type: 'select',
        options: [
          'Heavy-Duty Mild Steel (MS)',
          'Stainless Steel SS 304',
          'Stainless Steel SS 202',
          'Cast Iron / Malleable Iron',
          'Solid Brass',
          'Zinc Alloy',
        ],
        filterable: true,
      },
      {
        key: 'surfaceFinish',
        label: 'Corrosion Coating / Finish',
        type: 'select',
        options: [
          'Powder Coated Black',
          'Hot-Dip Galvanized',
          'Zinc Plated',
          'Satin Steel',
          'Antique Brass',
          'Raw Weldable',
        ],
        filterable: true,
      },
      {
        key: 'sizeDimensions',
        label: 'Size / Dimensions',
        type: 'text',
        placeholder: 'e.g., 8 inch / 12 inch / 16 mm pin',
      },
      {
        key: 'thicknessOrLoadRating',
        label: 'Plate Thickness / Load Capacity',
        type: 'text',
        placeholder: 'e.g., 4 mm plate / up to 250 kg gate',
      },
      {
        key: 'packFormat',
        label: 'Standard Pack Format',
        type: 'select',
        options: ['Single Piece', 'Pair (2 pcs)', 'Box of 6', 'Box of 12', 'Master Carton (Wholesale)'],
        filterable: true,
      },
      {
        key: 'outdoorRated',
        label: 'Weather / Outdoor Rated',
        type: 'boolean',
      },
    ],
  },
};

export type CategoryAttributeValue = string | number | boolean | string[];

export const CATEGORY_UNIT_OPTIONS: Record<CategorySlug, string[]> = {
  rice: [
    'kg',
    'gram',
    'packet',
    '1 kg pack',
    '5 kg bag',
    '10 kg bag',
    '25 kg bag',
    '50 kg bag',
    'quintal',
    'tonne',
    'metric tonne',
  ],
  honey: [
    'kg',
    'gram',
    'litre',
    '500 g jar',
    '1 kg jar',
    '5 kg container',
    '25 kg container',
    'drum',
    '50 kg drum',
    '100 kg bulk lot',
  ],
  'spices-masala': [
    'kg',
    'gram',
    'packet',
    '500 g pouch',
    '1 kg pouch',
    '5 kg bag',
    '10 kg bag',
    '25 kg bag',
    'quintal',
    'tonne',
  ],
  clothing: [
    'piece',
    'set',
    'packet',
    'set of 3',
    'set of 4',
    'pack of 5',
    'pack of 6',
    'dozen',
    'box of 12',
    'carton of 6 sets',
  ],
  'copper-brass': [
    'piece',
    'set',
    'kg',
    'set of 4',
    'set of 6',
    '5-piece set',
    '12-pc combo set',
    'dozen (12 pcs)',
    'carton (12 pcs)',
    'carton (24 pcs)',
    'carton (36 pcs)',
    'carton (48 pcs)',
    'carton (10 sets)',
    'master carton',
  ],
  'gate-hardware': [
    'piece',
    'pair',
    'set',
    'packet',
    'pack of 4',
    'pack of 6',
    'box of 12',
    'box of 12 pairs',
    'box of 15 pairs',
    'box of 20',
    'box of 24',
    'box of 40',
  ],
};

const EXTRA_VALID_UNITS_BY_CATEGORY: Record<CategorySlug, string[]> = {
  rice: ['25 kg sack', '50 kg sack', 'quintal (100 kg)', 'bag', 'sack', 'pouch', 'ton'],
  honey: ['25 kg pail', 'jar', 'bottle', 'container', 'pail', 'liter', 'litres', 'liters', 'ml', 'packet'],
  'spices-masala': ['25 kg sack', '50 kg sack', 'pouch', 'bag', 'jar', 'box', 'ton'],
  clothing: ['6-piece pack', 'pack', 'box', 'carton', 'pair'],
  'copper-brass': ['dozen', 'set', 'carton of 24', 'pair', 'box', 'pack', 'gram'],
  'gate-hardware': ['box of 6', 'dozen', 'pack', 'box', 'carton'],
};

const WEIGHT_UNIT_PATTERN =
  /^(?:(?:\d+(?:\.\d+)?\s*)?(?:g|gm|gms|grams?|kg|kgs|ml|l|litres?|liters?|quintal|tonnes?|tons?)(?:\s+(?:pack|packet|packets|bag|sack|pouch|jar|bottle|tin|can|container|pail|drum|bulk lot))?|(?:\d+(?:\.\d+)?\s+)?(?:packet|packets|pouch|bag|sack|jar|drum|container))$/i;
const COUNT_UNIT_PATTERN =
  /^(?:piece|pieces|pair|pairs|set|sets|dozen|pack|packs|packet|packets|box|boxes|carton|cartons|bundle|roll|unit|master carton)(?:\s+(?:of\s+)?\d+(?:\s*(?:pcs?|pieces?|sets?|pairs?))?|\s*\(\d+\s*(?:pcs?|pieces?|sets?|pairs?)\))?$/i;

export function getUnitOptionsForCategory(category: CategorySlug | string): string[] {
  return CATEGORY_UNIT_OPTIONS[category as CategorySlug] || CATEGORY_UNIT_OPTIONS.rice;
}

export function isValidSellingUnitForCategory(
  category: CategorySlug | string,
  rawUnit: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof rawUnit !== 'string') {
    return { ok: false, error: 'Please select or enter a valid unit for this product.' };
  }
  const unit = rawUnit.trim();
  if (!unit || unit.length > 60) {
    return { ok: false, error: 'Product unit must be between 1 and 60 characters.' };
  }
  if (/[\r\n\t<>]/.test(unit)) {
    return { ok: false, error: 'Product unit contains invalid characters.' };
  }

  const cat = category as CategorySlug;
  const known = new Set(
    [
      ...(CATEGORY_UNIT_OPTIONS[cat] || []),
      ...(EXTRA_VALID_UNITS_BY_CATEGORY[cat] || []),
    ].map((u) => u.toLowerCase()),
  );

  if (known.has(unit.toLowerCase())) {
    return { ok: true, value: unit };
  }

  if (cat === 'rice' || cat === 'honey' || cat === 'spices-masala') {
    if (WEIGHT_UNIT_PATTERN.test(unit)) {
      return { ok: true, value: unit };
    }
    return {
      ok: false,
      error: `Invalid unit "${unit}" for ${CATEGORY_ATTRIBUTE_SCHEMAS[cat]?.title || cat}. Please choose a weight or pack unit such as ${getUnitOptionsForCategory(cat).slice(0, 6).join(', ')}.`,
    };
  }

  if (cat === 'clothing' || cat === 'copper-brass' || cat === 'gate-hardware') {
    if (COUNT_UNIT_PATTERN.test(unit) || /^\d+-(?:pc|piece|set)\b/i.test(unit)) {
      return { ok: true, value: unit };
    }
    return {
      ok: false,
      error: `Invalid unit "${unit}" for ${CATEGORY_ATTRIBUTE_SCHEMAS[cat]?.title || cat}. Please choose a unit such as ${getUnitOptionsForCategory(cat).slice(0, 6).join(', ')}.`,
    };
  }

  return { ok: true, value: unit };
}

export function validateCategoryAttributesServer(
  category: CategorySlug | string,
  raw: unknown,
): { ok: true; attributes: Record<string, CategoryAttributeValue> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, attributes: {} };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'categoryAttributes must be a JSON object.' };
  }

  const schema = CATEGORY_ATTRIBUTE_SCHEMAS[category as CategorySlug];
  if (!schema) {
    return { ok: false, error: `No attribute schema found for category "${category}".` };
  }

  const fieldMap = new Map(schema.fields.map((f) => [f.key, f]));
  const result: Record<string, CategoryAttributeValue> = {};

  for (const [rawKey, val] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key) continue;
    const field = fieldMap.get(key);
    if (!field) {
      return {
        ok: false,
        error: `Unknown attribute "${key}" for category "${category}".`,
      };
    }

    if (val === undefined || val === null || val === '') {
      continue;
    }

    if (field.type === 'boolean') {
      if (typeof val !== 'boolean') {
        return { ok: false, error: `Attribute "${field.label}" must be true or false.` };
      }
      result[key] = val;
      continue;
    }

    if (field.type === 'number') {
      const n = typeof val === 'number' ? val : Number(val);
      if (!Number.isFinite(n)) {
        return { ok: false, error: `Attribute "${field.label}" must be a valid number.` };
      }
      result[key] = n;
      continue;
    }

    if (field.type === 'multiselect') {
      if (!Array.isArray(val)) {
        return { ok: false, error: `Attribute "${field.label}" must be an array of selections.` };
      }
      const cleaned = val
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => entry.trim().slice(0, 60));
      if (field.options && field.options.length > 0) {
        const invalidOpt = cleaned.find((opt) => !field.options!.includes(opt));
        if (invalidOpt) {
          return {
            ok: false,
            error: `Invalid option "${invalidOpt}" for "${field.label}".`,
          };
        }
      }
      if (cleaned.length > 0) {
        result[key] = Array.from(new Set(cleaned)).slice(0, 20);
      }
      continue;
    }

    if (typeof val !== 'string') {
      return { ok: false, error: `Attribute "${field.label}" must be a text value.` };
    }
    const trimmed = val.trim().slice(0, 160);
    if (!trimmed) continue;

    if (field.type === 'select' && field.options && field.options.length > 0) {
      if (!field.options.includes(trimmed)) {
        return {
          ok: false,
          error: `Invalid value "${trimmed}" for "${field.label}".`,
        };
      }
    }

    result[key] = trimmed;
  }

  return { ok: true, attributes: result };
}

export function sanitizeCategoryAttributes(
  category: CategorySlug | string,
  raw: unknown,
): Record<string, CategoryAttributeValue> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const schema = CATEGORY_ATTRIBUTE_SCHEMAS[category as CategorySlug];
  const input = raw as Record<string, unknown>;
  const result: Record<string, CategoryAttributeValue> = {};

  const allowedKeys = schema ? new Map(schema.fields.map((f) => [f.key, f])) : null;

  for (const [key, val] of Object.entries(input)) {
    const cleanKey = key.trim().slice(0, 60);
    if (!cleanKey) continue;
    const fieldDef = allowedKeys?.get(cleanKey);

    if (fieldDef?.type === 'boolean') {
      if (typeof val === 'boolean') result[cleanKey] = val;
      continue;
    }

    if (fieldDef?.type === 'multiselect' || Array.isArray(val)) {
      if (Array.isArray(val)) {
        const cleaned = val
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .map((entry) => entry.trim().slice(0, 60))
          .slice(0, 20);
        if (cleaned.length > 0) result[cleanKey] = cleaned;
      }
      continue;
    }

    if (fieldDef?.type === 'number') {
      const n = Number(val);
      if (Number.isFinite(n)) result[cleanKey] = n;
      continue;
    }

    if (typeof val === 'string') {
      const trimmed = val.trim().slice(0, 160);
      if (trimmed) result[cleanKey] = trimmed;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      result[cleanKey] = val;
    } else if (typeof val === 'boolean') {
      result[cleanKey] = val;
    }
  }

  return result;
}

export function formatCategoryAttributeEntries(
  category: CategorySlug,
  attributes?: Record<string, CategoryAttributeValue> | null,
): Array<{ key: string; label: string; displayValue: string }> {
  if (!attributes || typeof attributes !== 'object') return [];
  const schema = CATEGORY_ATTRIBUTE_SCHEMAS[category];
  const fieldByKey = new Map((schema?.fields || []).map((f) => [f.key, f]));
  const entries: Array<{ key: string; label: string; displayValue: string }> = [];

  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === '') continue;
    const def = fieldByKey.get(key);
    const label =
      def?.label ||
      key
        .replace(/([A-Z])/g, ' $1')
        .replace(/[_-]+/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase());

    let displayValue = '';
    if (typeof value === 'boolean') {
      displayValue = value ? 'Yes' : 'No';
    } else if (Array.isArray(value)) {
      displayValue = value.join(', ');
    } else {
      displayValue = String(value);
    }

    if (displayValue) {
      entries.push({ key, label, displayValue });
    }
  }

  return entries;
}

const SNAPSHOT_META_KEYS = new Set([
  'categorySlug',
  'sellingUnit',
  'weightOrSize',
  'size',
  'color',
]);

export function formatAttributesSnapshotEntries(
  snapshot?: Record<string, unknown> | null,
): Array<{ key: string; label: string; displayValue: string }> {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return [];
  const rawCategory =
    typeof snapshot.categorySlug === 'string' && snapshot.categorySlug in CATEGORY_ATTRIBUTE_SCHEMAS
      ? (snapshot.categorySlug as CategorySlug)
      : null;
  const fieldByKey = new Map(
    (rawCategory ? CATEGORY_ATTRIBUTE_SCHEMAS[rawCategory]?.fields : [])?.map((f) => [f.key, f]) || [],
  );

  const entries: Array<{ key: string; label: string; displayValue: string }> = [];
  for (const [key, value] of Object.entries(snapshot)) {
    if (SNAPSHOT_META_KEYS.has(key)) continue;
    if (value === undefined || value === null || value === '') continue;

    const def = fieldByKey.get(key);
    const label =
      def?.label ||
      key
        .replace(/([A-Z])/g, ' $1')
        .replace(/[_-]+/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase());

    let displayValue = '';
    if (typeof value === 'boolean') {
      displayValue = value ? 'Yes' : 'No';
    } else if (Array.isArray(value)) {
      const joined = value.filter((v) => typeof v === 'string' && v.trim()).join(', ');
      displayValue = joined;
    } else if (typeof value === 'string' || typeof value === 'number') {
      displayValue = String(value).trim();
    }

    if (displayValue) {
      entries.push({ key, label, displayValue });
    }
  }

  return entries;
}

