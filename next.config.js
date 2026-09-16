/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
      },
      {
        protocol: 'https',
        hostname: '*.supabase.co',
      },
    ],
  },
  headers: async () => {
    // CSP + Referrer-Policy (2026-09-16) — différés depuis l'audit sécurité
    // de la session 19 par crainte de régression (polices, caméra essai
    // virtuel, redirection Stripe/FedaPay). Vérifié après coup avant de
    // livrer : Stripe/FedaPay sont atteints par `window.location.href =
    // redirectUrl` (navigation complète, hors périmètre CSP, jamais un
    // fetch/iframe) ; MediaPipe n'est en réalité PAS utilisé côté client
    // (seulement mentionné dans le prompt Élodie) donc aucune caméra/WASM à
    // whitelister ; les polices passent par next/font (auto-hébergées,
    // aucun domaine externe). Seuls GA4/Meta Pixel (script + balises,
    // self-service depuis /admin/reglages) et Supabase (fetch/realtime côté
    // client) nécessitent des domaines externes.
    //
    // 'unsafe-inline' sur script-src reste nécessaire : Next.js App Router
    // injecte des scripts inline pour l'hydratation RSC (voir mémoire
    // tech-nextjs-csp — verrouiller au nonce demanderait un changement
    // d'architecture plus large, hors scope ici). 'unsafe-eval' seulement en
    // dev (HMR/React Refresh) — jamais en prod.
    const isDev = process.env.NODE_ENV !== 'production';
    const csp = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} https://www.googletagmanager.com https://connect.facebook.net`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://*.supabase.co https://res.cloudinary.com https://www.googletagmanager.com https://www.facebook.com",
      "font-src 'self' data:",
      "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://www.google-analytics.com https://*.google-analytics.com https://www.facebook.com",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; ');

    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Content-Security-Policy',
            value: csp,
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
