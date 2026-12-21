import { createNeonAuth } from "@neondatabase/neon-js/auth/next/server";

type NeonAuthHandlers = ReturnType<ReturnType<typeof createNeonAuth>["handler"]>;

let cachedHandlers: { baseUrl: string; secret: string; handlers: NeonAuthHandlers } | null = null;

/**
 * Returns the Neon Auth proxy handlers, or null when the server is not configured.
 * Server-only: reads NEON_AUTH_BASE_URL and NEON_AUTH_COOKIE_SECRET.
 */
export function getNeonAuthHandlers(): NeonAuthHandlers | null {
  const baseUrl = process.env.NEON_AUTH_BASE_URL?.trim();
  const secret = process.env.NEON_AUTH_COOKIE_SECRET?.trim();
  if (!baseUrl || !secret) return null;

  if (cachedHandlers?.baseUrl !== baseUrl || cachedHandlers.secret !== secret) {
    const handlers = createNeonAuth({ baseUrl, cookies: { secret } }).handler();
    cachedHandlers = { baseUrl, secret, handlers };
  }
  return cachedHandlers.handlers;
}
