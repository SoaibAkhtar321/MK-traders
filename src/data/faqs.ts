export interface FaqItem {
  q: string;
  a: string;
}

export interface FaqGroup {
  group: string;
  items: FaqItem[];
}

export const FAQ_GROUPS: FaqGroup[] = [
  {
    group: 'Wholesale Supply & Quotations',
    items: [
      {
        q: 'How do wholesalers and distributors request bulk pricing?',
        a: 'Click "Request Quote" in the navigation bar or "Request Price" on any product card to open our quick quotation form. Include your business name, product division, estimated volume, and destination so MK Traders can prepare tailored wholesale pricing.',
      },
      {
        q: 'What core product divisions does MK Traders supply?',
        a: 'MK Traders supplies six core Indian product divisions: Rice & Grains, Natural Honey, Spices & Masala (whole and ground), Clothing (cotton kurtas, casual shirts, and festive sets), Copper & Brass Utensils, and Gate Hardware & Fittings.',
      },
      {
        q: 'Are custom packaging and private-label formats available?',
        a: 'Yes. Depending on order volume, we quote both bulk commodity packaging (such as 25 kg / 50 kg rice sacks, poly-lined spice bags, honey drums, and contractor hardware boxes) and retail-ready consumer packaging for distributor brands.',
      },
    ],
  },
  {
    group: 'International Trade & Export Logistics',
    items: [
      {
        q: 'How are international freight rates calculated?',
        a: 'MK Traders never estimates or auto-charges international shipping without confirmed carrier rates. Submit an International Buyer Enquiry specifying destination country, target port, and volume to receive accurate air cargo or sea freight (EXW, FOB India, or CIF) quotations.',
      },
      {
        q: 'Can overseas buyers consolidate multiple categories in one enquiry?',
        a: 'Yes. Importers can select "Multiple Categories" in the International Export Desk form to discuss consolidated multi-SKU shipments across rice, honey, spices, apparel, copper & brassware, and hardware.',
      },
    ],
  },
  {
    group: 'Product Handling & Online Orders',
    items: [
      {
        q: 'Why does natural honey sometimes crystallize over time?',
        a: 'Natural crystallization is a normal physical characteristic of minimally processed honey, especially in cooler climates. Standing the sealed glass jar in warm water gently softens the honey without altering quality.',
      },
      {
        q: 'How are retail and wholesale online orders verified and paid?',
        a: 'Domestic orders support Cash on Delivery (where eligible) and verified online payments via UPI, cards, and net banking, while international orders support multi-currency checkout or export proforma invoicing with GST/IEC compliance.',
      },
    ],
  },
];
