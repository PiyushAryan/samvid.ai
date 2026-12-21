import { getNeonAuthHandlers } from "@/lib/neon-auth-server";

// Same region as the Neon project (aws-ap-southeast-1) to keep the proxy hop short.
export const preferredRegion = "sin1";

type RouteContext = { params: Promise<{ path: string[] }> };

function notConfigured(): Response {
  return Response.json({ message: "Authentication is not configured." }, { status: 503 });
}

async function proxyToNeonAuth(request: Request, context: RouteContext): Promise<Response> {
  let handlers: ReturnType<typeof getNeonAuthHandlers>;
  try {
    handlers = getNeonAuthHandlers();
  } catch (error) {
    console.error("Neon Auth proxy is misconfigured", error);
    return notConfigured();
  }
  if (!handlers) return notConfigured();

  const method = request.method.toUpperCase();
  if (!(method in handlers)) return new Response(null, { status: 405 });
  return handlers[method as keyof typeof handlers](request, context);
}

export const GET = proxyToNeonAuth;
export const POST = proxyToNeonAuth;
export const PUT = proxyToNeonAuth;
export const PATCH = proxyToNeonAuth;
export const DELETE = proxyToNeonAuth;
