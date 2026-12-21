import { afterEach, beforeEach, expect, test, vi } from "vitest";

const sdk = vi.hoisted(() => {
  const upstream = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  const handlers = { GET: upstream, POST: upstream, PUT: upstream, DELETE: upstream, PATCH: upstream };
  return {
    upstream,
    createNeonAuth: vi.fn(() => ({ handler: () => handlers }))
  };
});

vi.mock("@neondatabase/neon-js/auth/next/server", () => ({
  createNeonAuth: sdk.createNeonAuth
}));

const authBaseUrl = "https://ep-test.neonauth.c-3.ap-southeast-1.aws.neon.tech/neondb/auth";
const cookieSecret = "x".repeat(32);

function context(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

async function loadRoute() {
  vi.resetModules();
  return import("./route");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEON_AUTH_BASE_URL", authBaseUrl);
  vi.stubEnv("NEON_AUTH_COOKIE_SECRET", cookieSecret);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("forwards browser sign-in requests to Neon Auth from the server", async () => {
  const { POST } = await loadRoute();
  const request = new Request("https://samvid.online/api/neon-auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email: "asha@example.com", password: "secret" })
  });
  const routeContext = context(["sign-in", "email"]);

  const response = await POST(request, routeContext);

  expect(response.status).toBe(200);
  expect(sdk.createNeonAuth).toHaveBeenCalledWith({
    baseUrl: authBaseUrl,
    cookies: { secret: cookieSecret }
  });
  expect(sdk.upstream).toHaveBeenCalledWith(request, routeContext);
});

test("creates the Neon Auth server instance once across requests", async () => {
  const { GET } = await loadRoute();

  await GET(new Request("https://samvid.online/api/neon-auth/get-session"), context(["get-session"]));
  await GET(new Request("https://samvid.online/api/neon-auth/token"), context(["token"]));

  expect(sdk.createNeonAuth).toHaveBeenCalledOnce();
  expect(sdk.upstream).toHaveBeenCalledTimes(2);
});

test("returns 503 without contacting Neon when the Auth URL is missing", async () => {
  vi.stubEnv("NEON_AUTH_BASE_URL", "");
  const { POST } = await loadRoute();

  const response = await POST(
    new Request("https://samvid.online/api/neon-auth/sign-in/email", { method: "POST" }),
    context(["sign-in", "email"])
  );

  expect(response.status).toBe(503);
  await expect(response.json()).resolves.toEqual({ message: "Authentication is not configured." });
  expect(sdk.createNeonAuth).not.toHaveBeenCalled();
});

test("returns 503 when the cookie secret is missing", async () => {
  vi.stubEnv("NEON_AUTH_COOKIE_SECRET", "");
  const { GET } = await loadRoute();

  const response = await GET(new Request("https://samvid.online/api/neon-auth/get-session"), context(["get-session"]));

  expect(response.status).toBe(503);
  expect(sdk.createNeonAuth).not.toHaveBeenCalled();
});

test("returns 503 when Neon Auth rejects the server configuration", async () => {
  sdk.createNeonAuth.mockImplementationOnce(() => {
    throw new Error("cookies.secret must be at least 32 characters long");
  });
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { GET } = await loadRoute();

  const response = await GET(new Request("https://samvid.online/api/neon-auth/get-session"), context(["get-session"]));

  expect(response.status).toBe(503);
  expect(consoleError).toHaveBeenCalled();
  consoleError.mockRestore();
});
