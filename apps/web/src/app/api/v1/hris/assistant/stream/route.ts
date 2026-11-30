import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ponytail: bypass Next.js rewrites() (http-proxy punya proxyTimeout 30s yang memutus koneksi SSE)
export async function GET(req: NextRequest) {
  const backendUrl = (process.env.BACKEND_URL || "http://127.0.0.1:3030").replace(/\/$/, "");
  const search = req.nextUrl.search || "";
  const targetUrl = `${backendUrl}/api/v1/hris/assistant/stream${search}`;

  const headers: Record<string, string> = {
    Accept: "text/event-stream",
  };
  const cookie = req.headers.get("cookie");
  if (cookie) headers.cookie = cookie;
  const auth = req.headers.get("authorization");
  if (auth) headers.authorization = auth;

  try {
    const upstream = await fetch(targetUrl, {
      headers,
      cache: "no-store",
      signal: req.signal,
    });

    if (!upstream.ok || !upstream.body) {
      return new Response(upstream.body, { status: upstream.status });
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch {
    return new Response("SSE upstream unreachable", { status: 502 });
  }
}
