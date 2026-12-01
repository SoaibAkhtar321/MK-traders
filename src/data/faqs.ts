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
        a: 'MK Traders focuses exclusively on four Indian trading divisions: Premium Rice (Basmati and non-Basmati varieties), Natural Honey, Indian Spices & Masala (whole and ground), and Handcrafted Solid Brass Utensils.',
      },
      {
        q: 'Are custom packaging and private-label formats available?',
        a: 'Yes. Depending on order volume, we quote both bulk commodity packaging (such as 25 kg / 50 kg rice sacks, poly-lined spice bags, and honey drums) and retail-ready consumer packaging for distributor brands.',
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
        a: 'Yes. Importers can select "Multiple Categories" in the International Export Desk form to discuss consolidated multi-SKU shipments across rice, honey, spices, and solid brassware.',
      },
    ],
  },
  {
    group: 'Product Handling & Demo Checkout',
    items: [
      {
        q: 'Why does natural honey sometimes crystallize over time?',
        a: 'Natural crystallization is a normal physical characteristic of minimally processed honey, especially in cooler climates. Standing the sealed glass jar in warm water gently softens the honey without altering quality.',
      },
      {
        q: 'Does the online checkout process live payments?',
        a: 'No. The direct pack order bag and payment page operate as a sandbox demonstration showcasing domestic and international checkout flows without processing real payments. Production gateways can be integrated prior to live launch.',
      },
    ],
  },
];
