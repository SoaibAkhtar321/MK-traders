import { Suspense } from 'react';
import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { ContactPage } from '../../pages/ContactPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = buildPageMetadata({
  title: 'Contact & Wholesale / Export Enquiry | MK Traders',
  description:
    'Contact MK Traders for retail order support, wholesale bulk quotations, custom packaging, and international export freight enquiries.',
  path: '/contact',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Contact', path: '/contact' },
        ])}
      />
      <Suspense fallback={null}>
        <ContactPage />
      </Suspense>
    </>
  );
}
