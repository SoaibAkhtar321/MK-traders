import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { FAQ_GROUPS } from '../../data/faqs';
import { FaqPage } from '../../views/FaqPage';
import {
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const FAQ_TITLE = 'Frequently Asked Questions (FAQs) | MK Traders';
const FAQ_DESCRIPTION =
  'Answers about MK Traders orders, minimum quantities, pricing, online payments, domestic shipping, international export quotes, returns, and policies.';

export const metadata: Metadata = buildPageMetadata({
  title: FAQ_TITLE,
  description: FAQ_DESCRIPTION,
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
          buildWebPageJsonLd({
            name: FAQ_TITLE,
            description: FAQ_DESCRIPTION,
            path: '/faq',
          }),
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
