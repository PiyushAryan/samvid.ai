import { createAuthClient } from "@neondatabase/neon-js/auth";

import { NEON_AUTH_PROXY_PATH } from "@/lib/neon-auth-path";

// Same-origin proxy: the browser never resolves Neon's hostname itself.
function createSameOriginAuthClient(origin: string) {
  return createAuthClient(`${origin}${NEON_AUTH_PROXY_PATH}`);
}

type AuthClient = ReturnType<typeof createSameOriginAuthClient>;

// Set at build time from the server-only NEON_AUTH_BASE_URL (see next.config.ts).
export const isNeonAuthConfigured = process.env.NEXT_PUBLIC_NEON_AUTH_ENABLED === "true";

export const PENDING_AUTH_EMAIL_KEY = "samvid-pending-auth-email";

// Refresh the Neon Auth JWT this long before it expires (tokens last 15 minutes).
const TOKEN_REFRESH_MARGIN_MS = 60_000;

let authClient: AuthClient | null = null;
let cachedAccessToken: { token: string; subject: string; expiresAtMs: number } | null = null;

export type SamvidAuthUser = {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
  image?: string | null;
};

export type SamvidAccountRole = "user" | "super_admin";
export type SamvidAccountState = "active" | "unclaimed";

export type SamvidAccount = {
  id: string;
  role: SamvidAccountRole;
  state: SamvidAccountState;
  workspace_id: string | null;
};

let currentAccount: SamvidAccount | null = null;

export function setCurrentAccount(account: SamvidAccount | null) {
  currentAccount = account;
}

export function getCurrentAccount() {
  return currentAccount;
}

export function getAuthClient(): AuthClient {
  if (!isNeonAuthConfigured) {
    throw new Error("Neon Auth is not configured. Set NEON_AUTH_BASE_URL and NEON_AUTH_COOKIE_SECRET for the frontend.");
  }
  if (typeof window === "undefined") {
    throw new Error("The Neon Auth client is only available in the browser.");
  }
  authClient ??= createSameOriginAuthClient(window.location.origin);
  return authClient;
}

export async function getAuthSession() {
  const result = await getAuthClient().getSession();
  if (result.error) throw result.error;
  return result.data;
}

export function clearAccessToken() {
  cachedAccessToken = null;
}

function readJwtClaims(token: string): { sub?: unknown; exp?: unknown } | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as { sub?: unknown; exp?: unknown };
  } catch {
    return null;
  }
}

/**
 * Requests a JWT from Neon Auth's /token endpoint through the same-origin proxy.
 *
 * Deliberately not getAuthClient().token(): the Neon SDK classifies any URL that
 * contains "/token" as a getSession call and answers it from its client-side
 * session cache without a network request, so the result has no token field.
 */
async function fetchNeonAuthJwt(): Promise<string | null> {
  const response = await fetch(`${NEON_AUTH_PROXY_PATH}/token`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" }
  });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null) as { token?: unknown } | null;
  return typeof body?.token === "string" && body.token ? body.token : null;
}

/**
 * Returns a Neon Auth JWT for the backend API.
 *
 * The session token from getSession() is not always a JWT when sessions go through
 * the same-origin proxy (its cached session responses omit the JWT header), so the
 * JWT is requested explicitly from the /token endpoint and cached per user until
 * shortly before it expires.
 */
export async function getAccessToken(): Promise<string> {
  const session = await getAuthSession();
  const userId = session?.user?.id;
  if (!userId) {
    clearAccessToken();
    throw new Error("Authentication required");
  }

  if (
    cachedAccessToken &&
    cachedAccessToken.subject === userId &&
    cachedAccessToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > Date.now()
  ) {
    return cachedAccessToken.token;
  }

  const token = await fetchNeonAuthJwt().catch(() => null);
  if (!token) {
    clearAccessToken();
    throw new Error("Authentication required");
  }

  const claims = readJwtClaims(token);
  cachedAccessToken = claims?.sub === userId && typeof claims.exp === "number"
    ? { token, subject: userId, expiresAtMs: claims.exp * 1000 }
    : null;
  return token;
}
