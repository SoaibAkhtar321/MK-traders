import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const TERMS_TITLE = 'Terms & Conditions | MK Traders';
const TERMS_DESCRIPTION =
  'Commercial terms governing retail purchases, bulk enquiries, payments, shipping, and website usage on MK Traders.';

export const metadata: Metadata = buildPageMetadata({
  title: TERMS_TITLE,
  description: TERMS_DESCRIPTION,
  path: '/terms',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: TERMS_TITLE,
            description: TERMS_DESCRIPTION,
            path: '/terms',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Terms & Conditions', path: '/terms' },
          ]),
        ]}
      />
      <PolicyPage type="terms" />
    </>
  );
}
