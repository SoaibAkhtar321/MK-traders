import { Suspense } from 'react';
import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { ContactPage } from '../../views/ContactPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const CONTACT_TITLE = 'Contact MK Traders | Wholesale, Export & Retail Desk';
const CONTACT_DESCRIPTION =
  'Contact MK Traders in Rampur, UP for retail support, wholesale quotations, custom bulk packaging, export freight enquiries, and showroom directions.';

export const metadata: Metadata = buildPageMetadata({
  title: CONTACT_TITLE,
  description: CONTACT_DESCRIPTION,
  path: '/contact',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: CONTACT_TITLE,
            description: CONTACT_DESCRIPTION,
            path: '/contact',
            pageType: 'ContactPage',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Contact', path: '/contact' },
          ]),
        ]}
      />
      <Suspense
        fallback={
          <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
            <div className="mk-container py-14 sm:py-16">
              <p className="eyebrow-label text-[#F0D89B] mb-2">Retail · Wholesale · Export Desk</p>
              <h1 className="font-serif text-4xl sm:text-5xl font-semibold text-white mb-4">
                Contact MK Traders
              </h1>
              <p className="text-sm sm:text-base text-[#EAF1EC] max-w-2xl leading-relaxed">
                {CONTACT_DESCRIPTION}
              </p>
            </div>
          </section>
        }
      >
        <ContactPage />
      </Suspense>
    </>
  );
}
