// Same-origin path where the Next.js server proxies Neon Auth. The browser only
// talks to this path, so sign-in does not depend on the visitor's DNS resolving
// Neon's regional hostnames. Kept apart from /api/auth/*, which is the backend API.
export const NEON_AUTH_PROXY_PATH = "/api/neon-auth";
