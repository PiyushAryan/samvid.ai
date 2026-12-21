import { NextResponse, type NextRequest } from "next/server";

import { NEON_AUTH_PROXY_PATH } from "@/lib/neon-auth-path";

function isNeonAuthPath(pathname: string) {
  return pathname === NEON_AUTH_PROXY_PATH || pathname.startsWith(`${NEON_AUTH_PROXY_PATH}/`);
}

export function proxy(request: NextRequest) {
  const host = request.headers.get("host")?.split(":")[0]?.toLowerCase();
  if (host === "samvid.ai" || host === "www.samvid.ai" || host === "www.samvid.online") {
    const destination = request.nextUrl.clone();
    destination.protocol = "https:";
    destination.hostname = "samvid.online";
    destination.port = "";
    return NextResponse.redirect(destination, 308);
  }

  const { pathname } = request.nextUrl;
  // Next.js route handlers, not the backend API: blob uploads and the Neon Auth proxy.
  if (!pathname.startsWith("/api/") || pathname === "/api/blob-upload" || isNeonAuthPath(pathname)) {
    return NextResponse.next();
  }

  const apiOrigin = process.env.API_ORIGIN;
  if (!apiOrigin) {
    return NextResponse.json({ detail: "API origin is not configured" }, { status: 503 });
  }

  const destination = new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, apiOrigin);
  return NextResponse.rewrite(destination);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"]
};
