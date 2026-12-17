import type { LogHub } from "./inspect/hub";
import type { MockStore } from "./mcp/store";

export interface Env {
  /** Apex domain the worker serves, e.g. "mock4mcp.dev" ("localhost" in dev). */
  BASE_DOMAIN: string;
  /** HMAC secret used to sign codes, tokens and DCR client ids. */
  JWT_SECRET: string;
  MOCK_STORE: DurableObjectNamespace<MockStore>;
  LOG_HUB: DurableObjectNamespace<LogHub>;
  /** Cloudflare Turnstile (feedback votes). The widget is hidden until both are set. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** Cloudflare Access protecting /admin, e.g. "myteam.cloudflareaccess.com" and the app's AUD tag. */
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Cloudflare Web Analytics beacon token (optional). */
  WEB_ANALYTICS_TOKEN?: string;
}

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Template = any JSON where strings may contain {{ expressions }}. */
export type Template = Json;

export interface ServiceDef {
  id: string;
  name: string;
  description: string;
  /** Name of the real product this server imitates, shown on the website. */
  mimics?: string;
  /** Short text badge fallback, e.g. "HS". */
  icon?: string;
  color?: string;
  /** "simple-icons:<slug>" — resolved to logoSvg by the registry build. */
  logo?: string;
  logoSvg?: { path: string; hex: string };
  version?: string;
  instructions?: string;
  scopes?: string[];
  /** How long a user's sandbox data lives before being re-seeded from fixtures. */
  resetAfterHours?: number;
  tools: ToolDef[];
  /** collection name -> seed records (strings may be templates rendered per user). */
  data: Record<string, Json[]>;
}

export interface ToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Json;
  outputSchema?: Json;
  annotations?: Record<string, Json>;
  handler: Handler;
}

export type Expr = string; // e.g. "args.limit ?? 10"

export interface WhereClause {
  field: string | string[];
  op?: FilterOp;
  value: Template;
}

export type FilterOp =
  | "eq" | "ne" | "contains" | "startsWith" | "in"
  | "includes" | "includesCI" | "nonEmpty" | "exists" | "missing"
  | "gt" | "gte" | "lt" | "lte" | "after" | "before" | "newerThan" | "olderThan";

export interface QueryLanguage {
  input: Expr;
  /** "key" or "key:value" -> how to filter. For "key" entries the token value is used. */
  operators: Record<string, { field: string | string[]; op?: FilterOp; value?: Json }>;
  textFields: string[];
  /** Exclude records whose `field` includes any of `values` unless the query mentions one of `unless`. */
  defaultExclude?: { field: string; values: string[]; unless: string[] };
}

export interface ListHandler {
  type: "list";
  collection: string;
  where?: WhereClause[];
  search?: { text: Template; fields: string[] };
  query?: QueryLanguage;
  /** HubSpot-style [{filters:[{propertyName, operator, value}]}] (OR of ANDs). */
  filterGroups?: { input: Expr; fieldPrefix?: string };
  sort?: { input?: Expr; fieldPrefix?: string; default?: { field: string; direction?: "asc" | "desc" } };
  /** Cursor (offset) pagination via `cursor`, or 1-based page numbers via `page`. */
  pagination?: { limit?: Expr; cursor?: Expr; page?: Expr; defaultLimit?: number; maxLimit?: number };
  project?: Projection;
  /** Error message when nothing matches (e.g. "thread not found"); by default an empty list is returned. */
  notFoundIfEmpty?: string;
  response?: Template;
}

export interface Projection {
  /** Expression yielding a list of field names to keep inside `under`. */
  input: Expr;
  under: string;
}

export interface GetHandler {
  type: "get";
  collection: string;
  idField?: string;
  /** Single id expression, or `each` + `id` (evaluated per item) for batch reads. */
  id: Template;
  each?: Expr;
  project?: Projection;
  notFound?: string;
  response?: Template;
}

export interface IdStrategy {
  kind: "numeric" | "hex" | "uuid" | "sequence";
  length?: number;
  prefix?: string;
}

export interface CreateHandler {
  type: "create";
  collection: string;
  idField?: string;
  idStrategy?: IdStrategy;
  each?: Expr;
  record: Template;
  position?: "start" | "end";
  response?: Template;
}

export interface UpdateHandler {
  type: "update";
  collection: string;
  idField?: string;
  id: Template;
  each?: Expr;
  /** Deep-merged into the record. Undefined values are skipped. */
  patch?: Template;
  arrayOps?: { field: string; add?: Template; remove?: Template }[];
  notFound?: string;
  response?: Template;
}

export interface DeleteHandler {
  type: "delete";
  collection: string;
  idField?: string;
  id: Template;
  notFound?: string;
  response?: Template;
}

export interface StaticHandler {
  type: "static";
  response: Template;
}

/** Dispatch on an argument, e.g. GitHub's issue_read { method: "get" | "get_comments" }. */
export interface SwitchHandler {
  type: "switch";
  on: Expr;
  cases: Record<string, Handler>;
  default?: Handler;
}

export type Handler = ListHandler | GetHandler | CreateHandler | UpdateHandler | DeleteHandler | StaticHandler | SwitchHandler;

export interface MockUser {
  email: string;
  name: string;
  firstName: string;
  lastName: string;
  domain: string;
  /** Stable numeric id derived from the email, handy for account/portal ids. */
  accountId: number;
  /** Lowercase handle derived from the email, e.g. "ada-lovelace" (GitHub login, Slack handle…). */
  handle: string;
}

export interface RegisteredService extends ServiceDef {
  /** Hash of the service's fixtures; sandboxes re-seed when it changes. */
  dataHash: string;
}
