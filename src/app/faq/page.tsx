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
  title: 'Frequently Asked Questions (FAQs) | MK Traders',
  description:
    'Find clear answers about MK Traders accounts, products, pricing, orders, checkout, payments, domestic and international shipping, returns, cancellations, bulk orders, and privacy.',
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
            { name: 'FAQs', path: '/faq' },
          ]),
        ]}
      />
      <FaqPage />
    </>
  );
}
