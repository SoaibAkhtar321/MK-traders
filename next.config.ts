import type { NextConfig } from 'next';

const isProduction =
  process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';

function buildContentSecurityPolicy(): string {
  const directives = [
    "default-src 'self'",
    // Next.js hydration scripts + Razorpay, PayPal, Stripe, Cashfree, Cloudflare Turnstile
    // React 19 requires 'unsafe-eval' strictly in development mode for callstack reconstruction; never enabled in production.
    `script-src 'self' 'unsafe-inline'${isProduction ? '' : " 'unsafe-eval'"} https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://www.paypalobjects.com https://js.stripe.com https://sdk.cashfree.com https://challenges.cloudflare.com`,
    // Tailwind inline styles & Google Fonts
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    // Self, R2 custom domains/public URLs, Supabase storage, Razorpay/PayPal/Stripe/Cashfree assets, data/blob for local previews
    "img-src 'self' data: blob: https://*.r2.dev https://*.r2.cloudflarestorage.com https://*.supabase.co https://checkout.razorpay.com https://*.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://www.paypalobjects.com https://*.stripe.com https://*.cashfree.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    // API calls to self, Supabase, Razorpay, PayPal, Stripe, Cashfree, Cloudflare Turnstile, R2
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.razorpay.com https://lumberjack.razorpay.com https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://api-m.paypal.com https://api-m.sandbox.paypal.com https://api.stripe.com https://api.cashfree.com https://sandbox.cashfree.com https://challenges.cloudflare.com https://*.r2.dev https://*.r2.cloudflarestorage.com",
    // Hosted payment popups, Cloudflare Turnstile, & Google Maps showroom embed
    "frame-src 'self' https://www.google.com https://api.razorpay.com https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://js.stripe.com https://hooks.stripe.com https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com https://challenges.cloudflare.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://api.razorpay.com https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://checkout.stripe.com https://api.cashfree.com https://sandbox.cashfree.com",
  ];

  return directives.join('; ');
}

const nextConfig: NextConfig = {
  output: 'standalone',
  allowedDevOrigins: ['**.run.app', '*.run.app', 'localhost', '127.0.0.1'],
  images: {
    unoptimized: true,
  },
  async redirects() {
    return [
      {
        source: '/category/brass-utensils',
        destination: '/category/copper-brass',
        permanent: true,
      },
      {
        source: '/products',
        destination: '/shop',
        permanent: true,
      },
      {
        source: '/faqs',
        destination: '/faq',
        permanent: true,
      },
    ];
  },
  async headers() {
    const securityHeaders = [
      { key: 'Content-Security-Policy', value: buildContentSecurityPolicy() },
      {
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains; preload',
      },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
      },
    ];

    const noStoreHeaders = [
      { key: 'Cache-Control', value: 'private, no-store, no-cache, must-revalidate, max-age=0' },
      { key: 'Pragma', value: 'no-cache' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    ];

    return [
      { source: '/:path*', headers: securityHeaders },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      {
        source: '/sitemap.xml',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, s-maxage=300, stale-while-revalidate=600' },
        ],
      },
      { source: '/admin', headers: noStoreHeaders },
      { source: '/admin/:path*', headers: noStoreHeaders },
      { source: '/account', headers: noStoreHeaders },
      { source: '/cart', headers: noStoreHeaders },
      { source: '/checkout', headers: noStoreHeaders },
      { source: '/payment', headers: noStoreHeaders },
      { source: '/order-confirmation', headers: noStoreHeaders },
      { source: '/track-order', headers: noStoreHeaders },
      { source: '/login', headers: noStoreHeaders },
      { source: '/signup', headers: noStoreHeaders },
      { source: '/forgot-password', headers: noStoreHeaders },
      { source: '/reset-password', headers: noStoreHeaders },
      { source: '/verify-email', headers: noStoreHeaders },
      { source: '/auth/:path*', headers: noStoreHeaders },
      { source: '/search', headers: noStoreHeaders },
    ];
  },
};

export default nextConfig;
