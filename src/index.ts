/**
 * One Worker serves every host:
 *   mock4mcp.dev          -> redirect to www
 *   www.mock4mcp.dev      -> website
 *   oauth.mock4mcp.dev    -> OAuth 2.1 authorization server
 *   <service>.mock4mcp.dev -> mock MCP server (any folder under services/)
 */
import { SERVICES } from "./generated/registry";
import { buildEvent, prepare } from "./inspect/capture";
import { json, site, type Site } from "./lib/http";
import { handleService } from "./mcp/server";
import { handleOAuth } from "./oauth/server";
import type { Env } from "./types";
import { handleWeb } from "./web/site";

export { LogHub } from "./inspect/hub";
export { MockStore } from "./mcp/store";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!env.JWT_SECRET) return json({ error: "server_misconfigured", message: "JWT_SECRET is not set" }, 500);
    const url = new URL(req.url);
    const s = site(url, env.BASE_DOMAIN);
    // Everything except the website itself is captured for the inspector.
    const captured = (s.sub !== null && s.sub !== "" && s.sub !== "www") || (s.sub === "www" && (url.pathname === "/mcp" || url.pathname === "/a2a"));
    const start = Date.now();
    const reqCopy = captured ? prepare(req) : null;
    const res = await route(req, env, ctx, s, url);
    if (captured) {
      ctx.waitUntil(
        buildEvent(req, reqCopy, res, start)
          .then((ev) => env.LOG_HUB.get(env.LOG_HUB.idFromName("global")).record(ev))
          .catch((e) => console.error("capture failed", e)),
      );
    }
    return res;
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env, ctx: ExecutionContext, s: Site, url: URL): Promise<Response> {
    try {
      // The apex redirects to www, except /admin, which may be the path Cloudflare Access protects there.
      const isAdmin = url.pathname === "/admin" || url.pathname.startsWith("/admin/");
      if (s.sub === "" && !isAdmin) return Response.redirect(`${s.origin("www")}${url.pathname}${url.search}`, 301);
      if (s.sub === "") return await handleWeb(req, env, s, ctx);
      if (s.sub === "www" || s.sub === null) return await handleWeb(req, env, s, ctx);
      if (s.sub === "oauth") return await handleOAuth(req, env, s);
      const svc = SERVICES[s.sub];
      if (svc) return await handleService(req, env, s, svc, ctx);
      return json({ error: "not_found", message: `No mock server named "${s.sub}"`, servers: Object.keys(SERVICES) }, 404);
    } catch (e) {
      console.error("unhandled", e);
      return json({ error: "internal_error" }, 500);
    }
}
