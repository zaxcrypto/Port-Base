import type { NextConfig } from "next";

const EMBED_PERMISSIONS_POLICY = "camera=(self), microphone=(self), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self), clipboard-write=(self)";

// Baseline CSP shared by every route group: locks down default-src, plugins, <base>, form targets,
// frames, workers, fonts, media, and outbound connections. script-src keeps 'unsafe-inline' because
// Next.js emits inline RSC hydration scripts and the app ships three inline boot scripts; the only
// external script origin is the Telegram WebApp SDK loaded from https://telegram.org (layout.tsx).
const BASELINE_CSP = [
  "default-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline' https://telegram.org",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' https: wss:",
  "frame-src 'self' https://oauth.telegram.org",
].join("; ");

const EXTENSION_EMBED_HEADERS = [
  {
    key: "Content-Security-Policy",
    // frame-ancestors cannot pin extension IDs: CSP matches the bare chrome-extension: scheme
    // only (a browser platform limitation), so every real trust decision lives in the pinned-ID
    // checks of src/lib/fazer-extension-ids.ts instead.
    // frame-ancestors is enforced against the WHOLE ancestor chain, not just the direct parent:
    // the orb floats /panel inside an extension page which itself sits inside whatever site
    // the user is browsing, so an allowlist of named sites can never cover the orb's every-site
    // design and the frame dies with ERR_BLOCKED_BY_RESPONSE. `https:` admits any secure outer
    // page; clickjacking resistance for money movement does not come from this list but from the
    // mandatory useInPlainView check plus the passkey/PIN step-up every execution requires.
    value: `${BASELINE_CSP}; frame-ancestors 'self' chrome-extension: https:`,
  },
  {
    key: "Permissions-Policy",
    value: EMBED_PERMISSIONS_POLICY,
  },
];

// Same embed surface minus `https:`: only Fazer itself, the extension's own pages, and
// Telegram may frame these routes - an arbitrary outer site can no longer wrap them.
const EXTENSION_ONLY_EMBED_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: `${BASELINE_CSP}; frame-ancestors 'self' chrome-extension: https://web.telegram.org https://*.telegram.org`,
  },
  {
    key: "Permissions-Policy",
    value: EMBED_PERMISSIONS_POLICY,
  },
];

const EXTENSION_EMBED_ROUTES = [
  "/wallet/:path*",
  "/send/:path*",
  "/claim/:path*",
  "/refunds/:path*",
  "/chat/:path*",
  "/settings/:path*",
  "/bridge/:path*",
  "/gateway/:path*",
  "/vaults/:path*",
  "/profile/:path*",
  "/receive/:path*",
] as const;

const nextConfig: NextConfig = {
  /* config options here */
  // Pinned Fazer extension IDs reach client bundles inlined at build time (they are exactly as
  // public as the extension itself). `src/lib/fazer-extension-ids.ts` resolves them; unset means
  // no extension is trusted anywhere, which is the safe default for a production deployment.
  env: {
    FAZER_EXTENSION_IDS: process.env.FAZER_EXTENSION_IDS ?? "",
    FAZER_EXTENSION_IDS_DEV: process.env.FAZER_EXTENSION_IDS_DEV ?? "",
    ALLOWED_EXTENSION_IDS: process.env.ALLOWED_EXTENSION_IDS ?? "",
  },
  images: {
    remotePatterns: [
      // Social profile avatars only (see src/components/social-avatar.tsx); each host is pinned
      // to the path prefix that actually serves those images so the optimizer cannot be turned
      // into a fetch proxy for arbitrary content on the same CDN.
      { protocol: "https", hostname: "pbs.twimg.com", pathname: "/profile_images/**" },
      { protocol: "https", hostname: "avatars.githubusercontent.com", pathname: "/u/**" },
      { protocol: "https", hostname: "cdn.discordapp.com", pathname: "/avatars/**" },
      { protocol: "https", hostname: "cdn.discordapp.com", pathname: "/embed/avatars/**" },
      { protocol: "https", hostname: "lh3.googleusercontent.com", pathname: "/a/**" },
      { protocol: "https", hostname: "lh3.googleusercontent.com", pathname: "/a-/**" },
    ],
    localPatterns: [{ pathname: "/**" }],
  },
  cacheComponents: true,
  // The CDP SDK lazy-loads optional x402 peer modules at runtime; bundling it makes Turbopack
  // resolve those dynamic imports at build time and fail. Keeping it external leaves resolution to Node.
  serverExternalPackages: ["@coinbase/cdp-sdk"],
  // For presenting from a dev server: FAZER_DEMO=1 (or legacy DOTS_DEMO=1) hides Next's development badge. Errors still show.
  devIndicators: process.env.FAZER_DEMO === "1" || process.env.DOTS_DEMO === "1" ? false : undefined,
  // Only Fazer itself and the Fazer extension's popup and side panel may frame these pages, so no other site
  // can overlay them to trick a click. An extension page's frames only get the Dots session if that
  // extension was given access to this site. The panel and orb-reachable app routes alone may also sit inside
  // x.com, where the extension draws the wallet on the page. The later entries win over /:path*.
  async redirects() {
    // Send browsers carrying a non-empty Better Auth session cookie straight from `/` to `/wallet`
    // at the routing layer (HTTP 307), before app/loading.tsx streams a first FazerBootScreen splash.
    // Leaves Telegram Mini App launches untouched (startapp / tgWebAppData / tgWebAppPlatform).
    // Stale cookies resolve cleanly on /wallet via RequireSession -> /sign-in (no redirect loop).
    const tmaMissing = [
      { type: "query" as const, key: "tgWebAppData" },
      { type: "query" as const, key: "tgWebAppPlatform" },
      { type: "query" as const, key: "startapp" },
    ];
    return [
      {
        source: "/",
        has: [{ type: "cookie" as const, key: "__Secure-better-auth.session_token", value: ".+" }],
        missing: tmaMissing,
        destination: "/wallet",
        permanent: false,
      },
      {
        source: "/",
        has: [{ type: "cookie" as const, key: "better-auth.session_token", value: ".+" }],
        missing: tmaMissing,
        destination: "/wallet",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Telegram WebApp browsers (web.telegram.org, *.telegram.org) and Fazer's own extension may
          // frame the app; every other origin is denied so no third-party site can clickjack a payment.
          { key: "Content-Security-Policy", value: `${BASELINE_CSP}; frame-ancestors 'self' chrome-extension: https://web.telegram.org https://*.telegram.org` },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // QR scanning needs the camera and voice/video calls the mic; nothing else is granted.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
        ],
      },
      {
        source: "/verify/:path*",
        headers: EXTENSION_EMBED_HEADERS,
      },
      {
        source: "/panel/:path*",
        headers: EXTENSION_EMBED_HEADERS,
      },
      ...EXTENSION_EMBED_ROUTES.map((source) => ({
        source,
        headers: EXTENSION_ONLY_EMBED_HEADERS,
      })),
      {
        source: "/brand/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600, must-revalidate" }],
      },
    ];
  },
  partialPrefetching: true,
  experimental: {
    agentUpgrade: "security",
    ...(process.env.NEXT_BUILD_CPUS ? { cpus: Number(process.env.NEXT_BUILD_CPUS) } : {}),
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
