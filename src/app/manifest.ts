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
        src: '/assets/images/mk_traders_emblem_1796147041374.jpg',
        sizes: '192x192',
        type: 'image/jpeg',
        purpose: 'any',
      },
      {
        src: '/assets/images/mk_traders_emblem_1796147041374.jpg',
        sizes: '512x512',
        type: 'image/jpeg',
        purpose: 'any',
      },
    ],
  };
}
