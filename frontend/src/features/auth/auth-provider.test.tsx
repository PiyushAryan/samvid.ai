import { render, screen, waitFor } from "@testing-library/react";
import { usePathname, useSearchParams } from "next/navigation";
import { beforeEach, expect, test, vi } from "vitest";

import { AuthProvider, AuthRouteLoading, RequireAuth, useAuth } from "./auth-provider";
import { setTestUrl } from "@/test/mocks/next-navigation";

const authMocks = vi.hoisted(() => ({
  getAuthSession: vi.fn(),
  getAccessToken: vi.fn(),
  clearAccessToken: vi.fn(),
  checkWorkspaceAccess: vi.fn(),
  signOut: vi.fn()
}));

vi.mock("./auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth")>();
  return {
    ...actual,
    isNeonAuthConfigured: true,
    getAuthSession: authMocks.getAuthSession,
    getAccessToken: authMocks.getAccessToken,
    clearAccessToken: authMocks.clearAccessToken,
    checkWorkspaceAccess: authMocks.checkWorkspaceAccess,
    getAuthClient: () => ({ signOut: authMocks.signOut })
  };
});

function renderProtectedRoute() {
  setTestUrl("/contracts");
  return render(
    <AuthProvider>
      <RequireAuth><div>Private workspace</div></RequireAuth>
      <LocationProbe />
    </AuthProvider>
  );
}

function LocationProbe() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  return <output data-testid="location">{`${pathname}${search ? `?${search}` : ""}`}</output>;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  authMocks.signOut.mockResolvedValue({});
  authMocks.getAccessToken.mockResolvedValue("neon-auth-jwt");
});

test("checks workspace access with the Neon Auth JWT, not the session token", async () => {
  authMocks.getAuthSession.mockResolvedValue({
    user: { id: "u1", email: "asha@example.com", name: "Asha", emailVerified: true },
    session: { token: "opaque-session-token" }
  });
  authMocks.checkWorkspaceAccess.mockResolvedValue({
    status: "allowed",
    profile: {
      user: { subject: "u1", email: "asha@example.com", name: "Asha", email_verified: true },
      account: { id: "account-1", role: "user", state: "active", workspace_id: "user-1" }
    }
  });

  render(<AuthProvider><AuthStateProbe /></AuthProvider>);

  await waitFor(() => expect(screen.getByTestId("auth-state")).toHaveTextContent("allowed"));
  expect(authMocks.checkWorkspaceAccess).toHaveBeenCalledWith("neon-auth-jwt");
});

test("treats a session without an issuable JWT as signed out", async () => {
  authMocks.getAuthSession.mockResolvedValue({
    user: { id: "u1", email: "asha@example.com", name: "Asha", emailVerified: true },
    session: { token: "opaque-session-token" }
  });
  authMocks.getAccessToken.mockRejectedValue(new Error("Authentication required"));

  render(<AuthProvider><AuthStateProbe /></AuthProvider>);

  await waitFor(() => expect(authMocks.getAccessToken).toHaveBeenCalled());
  expect(screen.getByTestId("auth-state")).toHaveTextContent("idle");
  expect(authMocks.checkWorkspaceAccess).not.toHaveBeenCalled();
});

test("drops the cached JWT when the API reports the session is no longer valid", async () => {
  authMocks.getAuthSession.mockResolvedValue({ user: null, session: null });

  render(<AuthProvider><AuthStateProbe /></AuthProvider>);
  await waitFor(() => expect(authMocks.getAuthSession).toHaveBeenCalled());

  window.dispatchEvent(new Event("samvid:auth-required"));

  expect(authMocks.clearAccessToken).toHaveBeenCalledOnce();
});

test("uses the saved theme favicon while authentication is loading", () => {
  window.localStorage.setItem("samvid-theme", "dark");

  render(<AuthRouteLoading label="Checking your session" />);

  expect(screen.getByRole("main", { name: "Checking your session" })).toHaveAttribute("data-theme", "dark");
  expect(document.querySelector(".auth-route-loading-logo")).toHaveAttribute("src", "/favicon-dark.svg");
});

test("marks an unverified session without checking workspace access", async () => {
  authMocks.getAuthSession.mockResolvedValue({
    user: { id: "u1", email: "asha@example.com", name: "Asha", emailVerified: false },
    session: { token: "token" }
  });

  render(<AuthProvider><AuthStateProbe /></AuthProvider>);

  await waitFor(() => expect(screen.getByTestId("auth-state")).toHaveTextContent("unverified"));
  expect(authMocks.checkWorkspaceAccess).not.toHaveBeenCalled();
});

function AuthStateProbe() {
  const { accessStatus } = useAuth();
  return <output data-testid="auth-state">{accessStatus}</output>;
}

test("shows a dedicated state when account provisioning rejects access", async () => {
  authMocks.getAuthSession.mockResolvedValue({
    user: { id: "u1", email: "asha@example.com", name: "Asha", emailVerified: true },
    session: { token: "token" }
  });
  authMocks.checkWorkspaceAccess.mockResolvedValue({
    status: "denied",
    message: "This account does not have access to the Samvid workspace"
  });

  renderProtectedRoute();

  expect(await screen.findByRole("heading", { name: "This account is not available." })).toBeInTheDocument();
  expect(screen.getByText(/does not have access/)).toBeInTheDocument();
  expect(screen.queryByText("Private workspace")).not.toBeInTheDocument();
});

test("renders the workspace only after backend authorization succeeds", async () => {
  authMocks.getAuthSession.mockResolvedValue({
    user: { id: "u1", email: "asha@example.com", name: "Asha", emailVerified: true },
    session: { token: "token" }
  });
  authMocks.checkWorkspaceAccess.mockResolvedValue({
    status: "allowed",
    profile: {
      user: { subject: "u1", email: "asha@example.com", name: "Asha", email_verified: true },
      account: { id: "account-1", role: "user", state: "active", workspace_id: "user-1" }
    }
  });

  renderProtectedRoute();

  expect(await screen.findByText("Private workspace")).toBeInTheDocument();
});

test("keeps the workspace visible during a background session refresh", async () => {
  authMocks.getAuthSession.mockResolvedValueOnce({
    user: { id: "u1", email: "asha@example.com", name: "Asha", emailVerified: true },
    session: { token: "token" }
  });
  authMocks.checkWorkspaceAccess.mockResolvedValueOnce({
    status: "allowed",
    profile: {
      user: { subject: "u1", email: "asha@example.com", name: "Asha", email_verified: true },
      account: { id: "account-1", role: "user", state: "active", workspace_id: "user-1" }
    }
  });

  renderProtectedRoute();

  expect(await screen.findByText("Private workspace")).toBeInTheDocument();

  let resolveRefresh!: (value: unknown) => void;
  authMocks.getAuthSession.mockReturnValueOnce(new Promise((resolve) => {
    resolveRefresh = resolve;
  }));
  document.dispatchEvent(new Event("visibilitychange"));

  await waitFor(() => expect(authMocks.getAuthSession).toHaveBeenCalledTimes(2));
  expect(screen.getByText("Private workspace")).toBeInTheDocument();
  expect(screen.queryByRole("main", { name: "Loading your workspace" })).not.toBeInTheDocument();

  resolveRefresh({
    user: { id: "u1", email: "asha@example.com", name: "Asha", emailVerified: true },
    session: { token: "token" }
  });
});
