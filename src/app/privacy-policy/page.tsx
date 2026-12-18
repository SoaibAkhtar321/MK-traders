import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const PRIVACY_TITLE = 'Privacy Policy | MK Traders';
const PRIVACY_DESCRIPTION =
  'DPDP Act 2023 aligned Privacy Policy explaining how MK Traders collects, uses, protects, and manages customer personal data, consent, and rights.';

export const metadata: Metadata = buildPageMetadata({
  title: PRIVACY_TITLE,
  description: PRIVACY_DESCRIPTION,
  path: '/privacy-policy',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: PRIVACY_TITLE,
            description: PRIVACY_DESCRIPTION,
            path: '/privacy-policy',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Privacy Policy', path: '/privacy-policy' },
          ]),
        ]}
      />
      <PolicyPage type="privacy" />
    </>
  );
}
