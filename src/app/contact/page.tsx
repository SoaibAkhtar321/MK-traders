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
      <ContactPage />
    </>
  );
}
