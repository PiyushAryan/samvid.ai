import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  {
    key: "Content-Security-Policy",
    value: "default-src 'self'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline' https://app.cal.com; frame-src 'self' blob: https://app.cal.com; connect-src 'self' https://*.cal.com https://*.neon.build https://vercel.com https://blob.vercel-storage.com https://*.blob.vercel-storage.com"
  }
];

const nextConfig: NextConfig = {
  env: {
    // The browser only needs to know whether auth is on; the Neon Auth URL stays
    // server-side and is reached through the same-origin /api/neon-auth proxy.
    NEXT_PUBLIC_NEON_AUTH_ENABLED: process.env.NEON_AUTH_BASE_URL?.trim() ? "true" : "false"
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  }
};

export default nextConfig;
