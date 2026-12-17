export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS, ...headers },
  });
}

export function html(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      ...headers,
    },
  });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Hostname-based routing that works for both mock4mcp.dev and *.localhost:8787 in dev. */
export interface Site {
  /** "www", "oauth", a service id, "" for the apex, or null for an unrelated host. */
  sub: string | null;
  origin(sub: string): string;
}

export function site(url: URL, base: string): Site {
  const host = url.hostname.toLowerCase();
  const port = url.port ? `:${url.port}` : "";
  const proto = base === "localhost" ? url.protocol : "https:";
  const origin = (sub: string) => `${proto}//${sub ? sub + "." : ""}${base}${port}`;
  let sub: string | null = null;
  if (host === base) sub = "";
  else if (host.endsWith("." + base)) sub = host.slice(0, -(base.length + 1));
  return { sub, origin };
}
