import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { proxy } from "./proxy";

beforeEach(() => {
  vi.stubEnv("API_ORIGIN", "https://api.example.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("keeps Neon Auth requests in the Next.js app instead of the backend API", () => {
  const response = proxy(new NextRequest("https://samvid.online/api/neon-auth/sign-in/email", { method: "POST" }));

  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(response.headers.get("x-middleware-rewrite")).toBeNull();
});

test("still sends the backend's /api/auth/me route to the API origin", () => {
  const response = proxy(new NextRequest("https://samvid.online/api/auth/me"));

  expect(response.headers.get("x-middleware-rewrite")).toBe("https://api.example.com/api/auth/me");
});

test("does not treat look-alike paths as Neon Auth routes", () => {
  const response = proxy(new NextRequest("https://samvid.online/api/neon-auth-admin/users"));

  expect(response.headers.get("x-middleware-rewrite")).toBe("https://api.example.com/api/neon-auth-admin/users");
});
