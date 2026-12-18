import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { AboutPage } from '../../views/AboutPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const ABOUT_TITLE = 'About MK Traders | Rampur Multi-Category Trading Store';
const ABOUT_DESCRIPTION =
  'Learn about MK Traders in Rampur, Uttar Pradesh — our shop, GST/IEC/MSME credentials, quality checks, and retail, wholesale & export fulfillment.';

export const metadata: Metadata = buildPageMetadata({
  title: ABOUT_TITLE,
  description: ABOUT_DESCRIPTION,
  path: '/about',
  image: '/assets/images/storefront_dual_proprietor_banner_1796926801319.jpg',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: ABOUT_TITLE,
            description: ABOUT_DESCRIPTION,
            path: '/about',
            pageType: 'AboutPage',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'About Us', path: '/about' },
          ]),
        ]}
      />
      <AboutPage />
    </>
  );
}
