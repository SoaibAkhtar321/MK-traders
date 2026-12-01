import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { FAQ_GROUPS } from '../../data/faqs';
import { FaqPage } from '../../views/FaqPage';
import {
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildPageMetadata,
} from '../../lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = buildPageMetadata({
  title: 'Buyer FAQ – Wholesale & Export Questions | MK Traders',
  description:
    'Answers for wholesale buyers, distributors, and international importers about MK Traders rice, honey, spices, brass utensils, packaging, and export quotations.',
  path: '/faq',
});

export default function Page() {
  const faqs = FAQ_GROUPS.flatMap((group) =>
    group.items.map((item) => ({ question: item.q, answer: item.a })),
  );

  return (
    <>
      <JsonLd
        data={[
          buildFaqJsonLd(faqs),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'FAQ', path: '/faq' },
          ]),
        ]}
      />
      <FaqPage />
    </>
  );
}
