/**
 * Request/response capture for the inspector. Handlers annotate the Request they're serving
 * (who it belongs to, which client, what it was); the router turns that plus the raw
 * request/response into a LogEvent and ships it to the LogHub in waitUntil().
 */
import { b64urlDecode } from "../lib/jwt";
import { knownAssistant } from "../oauth/clients";

export interface Annotation {
  /** Test email the request belongs to, when known. */
  owner?: string;
  service?: string;
  clientId?: string;
  /** Correlates the steps of one authorization flow (sign-in page → approve → token). */
  flow?: string;
  summary?: string;
  isError?: boolean;
}

export interface LogDetail {
  url: string;
  reqHeaders: [string, string][];
  reqBody: string | null;
  reqBodyTruncated?: boolean;
  resHeaders: [string, string][];
  resBody: string | null;
  resBodyTruncated?: boolean;
}

export interface LogEvent {
  ts: number;
  owner: string | null;
  service: string | null;
  clientId: string | null;
  clientLabel: string | null;
  flow: string | null;
  method: string;
  host: string;
  path: string;
  status: number;
  durationMs: number;
  summary: string;
  isError: boolean;
  detail: LogDetail;
}

const notes = new WeakMap<Request, Annotation>();

export function annotate(req: Request, a: Annotation) {
  const cur = notes.get(req) ?? {};
  for (const [k, v] of Object.entries(a)) if (v !== undefined && v !== null && v !== "") (cur as Record<string, unknown>)[k] = v;
  notes.set(req, cur);
}

/** Anyone can open the inspector for any email, so never store who sent the traffic. */
const DROP_HEADERS = /^(cf-connecting-ip|cf-connecting-ipv6|x-forwarded-for|x-real-ip|true-client-ip|cf-pseudo-ipv4|cf-ip(country|city|continent|latitude|longitude|postalcode|metrocode|region|regioncode|timezone)|cookie|x-client-ip)$/i;

const MAX_BODY = 64 * 1024;

function headerList(h: Headers): [string, string][] {
  const out: [string, string][] = [];
  h.forEach((v, k) => {
    if (!DROP_HEADERS.test(k)) out.push([k, v]);
  });
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

async function bodyText(r: Request | Response): Promise<{ text: string | null; truncated?: boolean }> {
  if (!r.body) return { text: null };
  try {
    const text = await r.text();
    if (!text) return { text: null };
    return text.length > MAX_BODY ? { text: text.slice(0, MAX_BODY), truncated: true } : { text };
  } catch {
    return { text: null };
  }
}

export function clientLabel(clientId: string | undefined | null): string | null {
  if (!clientId) return null;
  if (clientId.startsWith("https://")) {
    const known = knownAssistant(clientId);
    try {
      return known ?? new URL(clientId).hostname;
    } catch {
      return clientId;
    }
  }
  if (clientId.startsWith("dcr.")) {
    try {
      const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(clientId.slice(4).split(".")[1])));
      return `${payload.client_name ?? "MCP client"} (DCR)`;
    } catch {
      return "Registered client";
    }
  }
  return clientId;
}

/** Clone the request before handling so the body is still readable afterwards. */
export function prepare(req: Request): Request | null {
  return req.method === "GET" || req.method === "HEAD" ? null : req.clone();
}

export async function buildEvent(req: Request, reqCopy: Request | null, res: Response, start: number): Promise<LogEvent> {
  const url = new URL(req.url);
  const a = notes.get(req) ?? {};
  const [rb, sb] = await Promise.all([reqCopy ? bodyText(reqCopy) : Promise.resolve<{ text: string | null; truncated?: boolean }>({ text: null }), bodyText(res.clone())]);
  return {
    ts: start,
    owner: a.owner ?? null,
    service: a.service ?? null,
    clientId: a.clientId ?? null,
    clientLabel: clientLabel(a.clientId),
    flow: a.flow ?? null,
    method: req.method,
    host: url.host,
    path: url.pathname + url.search,
    status: res.status,
    durationMs: Date.now() - start,
    summary: a.summary ?? defaultSummary(url.pathname),
    isError: a.isError ?? res.status >= 400,
    detail: {
      url: req.url,
      reqHeaders: headerList(req.headers),
      reqBody: rb.text,
      ...(rb.truncated ? { reqBodyTruncated: true } : {}),
      resHeaders: headerList(res.headers),
      resBody: sb.text,
      ...(sb.truncated ? { resBodyTruncated: true } : {}),
    },
  };
}

function defaultSummary(path: string): string {
  if (path.startsWith("/.well-known/oauth-protected-resource")) return "discovery: protected resource metadata";
  if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) return "discovery: authorization server metadata";
  return path;
}
