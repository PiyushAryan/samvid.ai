import { afterEach, beforeEach, expect, test, vi } from "vitest";

const sdk = vi.hoisted(() => {
  const client = {
    getSession: vi.fn(),
    token: vi.fn()
  };
  return { client, createAuthClient: vi.fn(() => client) };
});

vi.mock("@neondatabase/neon-js/auth", () => ({
  createAuthClient: sdk.createAuthClient
}));

function jwtFor(subject: string, expiresInSeconds = 900) {
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, "");
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return `${encode({ alg: "EdDSA" })}.${encode({ sub: subject, exp })}.signature`;
}

function sessionFor(userId: string) {
  return {
    data: {
      user: { id: userId, email: `${userId}@example.com`, emailVerified: true, name: userId },
      session: { token: "opaque-session-token" }
    },
    error: null
  };
}

function tokenResponse(token: string) {
  return new Response(JSON.stringify({ token }), { status: 200, headers: { "Content-Type": "application/json" } });
}

function mockTokenFetch(...responses: Response[]) {
  const fetchMock = vi.spyOn(globalThis, "fetch");
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  return fetchMock;
}

async function loadAuthSession() {
  vi.resetModules();
  return import("./auth-session");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_NEON_AUTH_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("creates the auth client against the same-origin Neon Auth route", async () => {
  const { getAuthClient } = await loadAuthSession();

  getAuthClient();

  expect(sdk.createAuthClient).toHaveBeenCalledOnce();
  expect(sdk.createAuthClient).toHaveBeenCalledWith(`${window.location.origin}/api/neon-auth`);
  expect(JSON.stringify(sdk.createAuthClient.mock.calls)).not.toContain("neon.tech");
});

test("reports Neon Auth as unconfigured when the server has no Auth URL", async () => {
  vi.stubEnv("NEXT_PUBLIC_NEON_AUTH_ENABLED", "false");
  const { getAuthClient, isNeonAuthConfigured } = await loadAuthSession();

  expect(isNeonAuthConfigured).toBe(false);
  expect(() => getAuthClient()).toThrow(/not configured/);
  expect(sdk.createAuthClient).not.toHaveBeenCalled();
});

test("returns the Neon Auth JWT from the proxied /token endpoint", async () => {
  const jwt = jwtFor("user-1");
  sdk.client.getSession.mockResolvedValue(sessionFor("user-1"));
  const fetchMock = mockTokenFetch(tokenResponse(jwt));
  const { getAccessToken } = await loadAuthSession();

  await expect(getAccessToken()).resolves.toBe(jwt);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls[0][0]).toBe("/api/neon-auth/token");
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "same-origin", cache: "no-store" });
});

test("does not use the SDK token() call, which the SDK answers from its session cache", async () => {
  // Real SDK behavior: URLs containing "/token" are treated as getSession and
  // answered from the client session cache without a request, so no token field.
  sdk.client.getSession.mockResolvedValue(sessionFor("user-1"));
  sdk.client.token.mockResolvedValue(sessionFor("user-1"));
  mockTokenFetch(tokenResponse(jwtFor("user-1")));
  const { getAccessToken } = await loadAuthSession();

  await expect(getAccessToken()).resolves.toMatch(/^[^.]+\.[^.]+\.signature$/);
  expect(sdk.client.token).not.toHaveBeenCalled();
});

test("reuses a fresh JWT for the same user", async () => {
  sdk.client.getSession.mockResolvedValue(sessionFor("user-1"));
  const fetchMock = mockTokenFetch(tokenResponse(jwtFor("user-1")));
  const { getAccessToken } = await loadAuthSession();

  await getAccessToken();
  await getAccessToken();

  expect(fetchMock).toHaveBeenCalledOnce();
});

test("fetches a new JWT when the signed-in user changes", async () => {
  sdk.client.getSession.mockResolvedValueOnce(sessionFor("user-1")).mockResolvedValueOnce(sessionFor("user-2"));
  const fetchMock = mockTokenFetch(tokenResponse(jwtFor("user-1")), tokenResponse(jwtFor("user-2")));
  const { getAccessToken } = await loadAuthSession();

  await getAccessToken();
  const second = await getAccessToken();

  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(JSON.parse(atob(second.split(".")[1])).sub).toBe("user-2");
});

test("fetches a new JWT when the cached one is about to expire", async () => {
  sdk.client.getSession.mockResolvedValue(sessionFor("user-1"));
  const fetchMock = mockTokenFetch(tokenResponse(jwtFor("user-1", 30)), tokenResponse(jwtFor("user-1")));
  const { getAccessToken } = await loadAuthSession();

  await getAccessToken();
  await getAccessToken();

  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("requires authentication when there is no session", async () => {
  sdk.client.getSession.mockResolvedValue({ data: null, error: null });
  const fetchMock = vi.spyOn(globalThis, "fetch");
  const { getAccessToken } = await loadAuthSession();

  await expect(getAccessToken()).rejects.toThrow("Authentication required");
  expect(fetchMock).not.toHaveBeenCalled();
});

test("requires authentication when Neon Auth will not issue a JWT", async () => {
  sdk.client.getSession.mockResolvedValue(sessionFor("user-1"));
  mockTokenFetch(new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }));
  const { getAccessToken } = await loadAuthSession();

  await expect(getAccessToken()).rejects.toThrow("Authentication required");
});

test("requires authentication when the token response has no JWT", async () => {
  sdk.client.getSession.mockResolvedValue(sessionFor("user-1"));
  mockTokenFetch(new Response(JSON.stringify(sessionFor("user-1").data), { status: 200 }));
  const { getAccessToken } = await loadAuthSession();

  await expect(getAccessToken()).rejects.toThrow("Authentication required");
});

test("clearAccessToken forces the next call to fetch a new JWT", async () => {
  sdk.client.getSession.mockResolvedValue(sessionFor("user-1"));
  const fetchMock = mockTokenFetch(tokenResponse(jwtFor("user-1")), tokenResponse(jwtFor("user-1")));
  const { clearAccessToken, getAccessToken } = await loadAuthSession();

  await getAccessToken();
  clearAccessToken();
  await getAccessToken();

  expect(fetchMock).toHaveBeenCalledTimes(2);
});
