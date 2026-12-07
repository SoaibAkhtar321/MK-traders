import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'MK Traders',
    short_name: 'MK Traders',
    description:
      'Indian trading and export storefront for Basmati rice, natural forest honey, authentic Indian spices, clothing, brassware, and hardware.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#F8F6F1',
    theme_color: '#173F32',
    icons: [
      {
        src: '/assets/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/assets/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
    ],
  };
}
