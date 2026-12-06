import type { Metadata, Viewport } from 'next';
import { Cormorant_Garamond, Plus_Jakarta_Sans } from 'next/font/google';
import { AppProviders } from '../components/AppProviders';
import { JsonLd } from '../components/JsonLd';
import {
  buildOrganizationJsonLd,
  buildWebSiteJsonLd,
  getSiteUrl,
} from '../lib/seo';
import { getServerBusinessSettings, getServerCatalog } from '../lib/server/catalog';
import './globals.css';

const cormorantGaramond = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-cormorant',
  display: 'swap',
});

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-plus-jakarta',
  display: 'swap',
});

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#173F32',
};

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: {
    default: 'MK Traders | Indian Multi-Category Retail, Wholesale & Export Marketplace',
    template: '%s',
  },
  description:
    'Indian trading and export storefront offering premium Basmati rice, natural forest honey, authentic Indian spices and masala, clothing, copper & brass utensils, and gate hardware for retail, wholesale, and international buyers.',
  applicationName: 'MK Traders',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'MK Traders',
  },
  icons: {
    icon: '/assets/images/mk_traders_emblem_1796147041374.jpg',
    shortcut: '/assets/images/mk_traders_emblem_1796147041374.jpg',
    apple: '/assets/images/mk_traders_emblem_1796147041374.jpg',
  },
  openGraph: {
    type: 'website',
    siteName: 'MK Traders',
    locale: 'en_IN',
    title: 'MK Traders',
    description:
      'Indian trading and export storefront offering premium Basmati rice, natural forest honey, authentic Indian spices and masala, and handcrafted brass utensils for retail, wholesale, and international buyers.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MK Traders',
    description:
      'Indian trading and export storefront offering premium Basmati rice, natural forest honey, authentic Indian spices and masala, and handcrafted brass utensils for retail, wholesale, and international buyers.',
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [initialProducts, businessSettings] = await Promise.all([
    getServerCatalog(),
    getServerBusinessSettings(),
  ]);

  return (
    <html
      lang="en"
      className={`${cormorantGaramond.variable} ${plusJakartaSans.variable}`}
    >
      <body className="antialiased bg-[#F8F6F1] text-[#141914]">
        <JsonLd data={[buildOrganizationJsonLd(businessSettings), buildWebSiteJsonLd()]} />
        <AppProviders
          initialProducts={initialProducts}
          initialBusinessSettings={businessSettings}
        >
          {children}
        </AppProviders>
      </body>
    </html>
  );
}
