/**
 * Generic, configuration-driven tool executor. A tool's `handler` block in tools.json
 * describes *what* to do with a collection; this file knows *how*.
 */
import type {
  CreateHandler, DeleteHandler, FilterOp, GetHandler, Handler, IdStrategy, ListHandler,
  MockUser, Projection, QueryLanguage, ServiceDef, ToolDef, UpdateHandler, WhereClause,
} from "../types";
import { evaluate, getPath, render, type Ctx } from "./template";
import { validateArgs } from "./validate";

export type Rec = Record<string, unknown>;

export interface Store {
  /** Returns undefined when the collection does not exist for this service. */
  load(collection: string): Promise<Rec[] | undefined>;
  save(collection: string, records: Rec[]): Promise<void>;
}

export class ToolError extends Error {}

export interface ToolOutcome {
  isError: boolean;
  result: unknown;
}

export function userFromEmail(email: string): MockUser {
  const clean = email.trim().toLowerCase();
  const [local, domain = "example.com"] = clean.split("@");
  const words = local.split(/[._+-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1));
  const firstName = words[0] ?? "Test";
  const lastName = words.slice(1).join(" ") || "User";
  let h = 0;
  for (const c of clean) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const handle = local.replace(/\+.*$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "test-user";
  return { email: clean, name: `${firstName} ${lastName}`, firstName, lastName, domain, accountId: 40_000_000 + (h % 9_000_000), handle };
}

export function baseCtx(service: ServiceDef, user: MockUser, args: unknown): Ctx {
  return { args: args ?? {}, user, service: { id: service.id, name: service.name } };
}

export async function executeTool(
  service: ServiceDef, tool: ToolDef, args: Record<string, unknown>, user: MockUser, store: Store,
): Promise<ToolOutcome> {
  const problems = validateArgs(tool.inputSchema, args);
  if (problems.length) {
    return { isError: true, result: { error: "INVALID_ARGUMENTS", message: `Invalid arguments for ${tool.name}`, details: problems } };
  }
  try {
    const ctx = baseCtx(service, user, args);
    const result = await runHandler(tool.handler, ctx, store);
    return { isError: false, result };
  } catch (e) {
    if (e instanceof ToolError) return { isError: true, result: { error: "REQUEST_FAILED", message: e.message } };
    throw e;
  }
}

async function runHandler(h: Handler, ctx: Ctx, store: Store): Promise<unknown> {
  switch (h.type) {
    case "static":
      return render(h.response, ctx);
    case "list":
      return runList(h, ctx, store);
    case "get":
      return runGet(h, ctx, store);
    case "create":
      return runCreate(h, ctx, store);
    case "update":
      return runUpdate(h, ctx, store);
    case "delete":
      return runDelete(h, ctx, store);
    case "switch": {
      const key = String(evaluate(h.on, ctx) ?? "");
      const next = h.cases[key] ?? h.default;
      if (!next) throw new ToolError(`Unsupported value "${key}". Expected one of: ${Object.keys(h.cases).join(", ")}`);
      return runHandler(next, ctx, store);
    }
  }
}

async function collection(store: Store, nameTpl: string, ctx: Ctx): Promise<{ name: string; records: Rec[] }> {
  const name = String(render(nameTpl, ctx) ?? "");
  const records = name ? await store.load(name) : undefined;
  if (!records) throw new ToolError(`Unknown object type or collection "${name}"`);
  return { name, records };
}

// ---------------------------------------------------------------- list

async function runList(h: ListHandler, ctx: Ctx, store: Store) {
  const { records } = await collection(store, h.collection, ctx);
  let rows = records.slice();

  for (const w of h.where ?? []) rows = applyWhere(rows, w, ctx);
  if (h.search) {
    const text = render(h.search.text, ctx);
    if (typeof text === "string" && text.trim()) {
      const terms = text.toLowerCase().split(/\s+/).filter(Boolean);
      rows = rows.filter((r) => {
        const hay = h.search!.fields.map((f) => stringify(getPath(r, f))).join(" \u0000 ").toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }
  }
  if (h.query) rows = applyQuery(rows, h.query, ctx);
  if (h.filterGroups) {
    const groups = evaluate(h.filterGroups.input, ctx);
    if (Array.isArray(groups) && groups.length) rows = applyFilterGroups(rows, groups, h.filterGroups.fieldPrefix ?? "");
  }
  if (h.sort) rows = applySort(rows, h.sort, ctx);

  const total = rows.length;
  if (!total && h.notFoundIfEmpty) throw new ToolError(String(render(h.notFoundIfEmpty, ctx)));
  const p = h.pagination ?? {};
  const max = p.maxLimit ?? 100;
  const limitRaw = p.limit ? Number(evaluate(p.limit, ctx)) : NaN;
  const limit = Math.max(1, Math.min(max, Number.isFinite(limitRaw) ? limitRaw : p.defaultLimit ?? 20));
  const cursorRaw = p.cursor ? evaluate(p.cursor, ctx) : undefined;
  const pageRaw = p.page ? Number(evaluate(p.page, ctx)) : NaN;
  const offset = Number.isFinite(pageRaw) && pageRaw >= 1
    ? (pageRaw - 1) * limit
    : Math.max(0, parseInt(String(cursorRaw ?? "0"), 10) || 0);
  let page = rows.slice(offset, offset + limit);
  const nextCursor = offset + limit < total ? String(offset + limit) : undefined;
  if (h.project) page = page.map((r) => project(r, h.project!, ctx));

  const rctx = { ...ctx, results: page, total, nextCursor, count: page.length, hasMore: !!nextCursor, nextPage: nextCursor ? Math.floor(offset / limit) + 2 : undefined };
  return h.response !== undefined ? render(h.response, rctx) : { results: page, total, ...(nextCursor ? { nextCursor } : {}) };
}

function applyWhere(rows: Rec[], w: WhereClause, ctx: Ctx): Rec[] {
  const value = render(w.value, ctx);
  if (value === undefined || value === null || value === "") return rows;
  const fields = Array.isArray(w.field) ? w.field : [w.field];
  return rows.filter((r) => fields.some((f) => matches(getPath(r, f), w.op ?? "eq", value)));
}

function stringify(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

const norm = (v: unknown) => stringify(v).toLowerCase();
const loose = (v: unknown) => norm(v).replace(/[^a-z0-9]/g, "");

function asNumberOrDate(v: unknown): number {
  if (typeof v === "number") return v;
  const s = stringify(v);
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  const t = Date.parse(s);
  return Number.isNaN(t) ? NaN : t;
}

function relativeCutoff(spec: string): number {
  const m = /^(\d+)([hdmy])$/i.exec(spec.trim());
  if (!m) return NaN;
  const n = Number(m[1]);
  const unit = { h: 3_600_000, d: 86_400_000, m: 30 * 86_400_000, y: 365 * 86_400_000 }[m[2].toLowerCase() as "h"]!;
  return Date.now() - n * unit;
}

export function matches(actual: unknown, op: FilterOp, expected: unknown): boolean {
  if (Array.isArray(actual) && !["includes", "includesCI", "nonEmpty", "exists", "missing"].includes(op)) {
    return op === "ne" ? actual.every((a) => matches(a, op, expected)) : actual.some((a) => matches(a, op, expected));
  }
  switch (op) {
    case "eq":
      return norm(actual) === norm(expected);
    case "ne":
      return norm(actual) !== norm(expected);
    case "contains":
      return norm(actual).includes(norm(expected));
    case "startsWith":
      return norm(actual).startsWith(norm(expected));
    case "in":
      return (Array.isArray(expected) ? expected : [expected]).some((e) => norm(e) === norm(actual));
    case "includes":
      return Array.isArray(actual) && (Array.isArray(expected) ? expected : [expected]).every((e) => actual.includes(e));
    case "includesCI": {
      if (!Array.isArray(actual)) return false;
      const want = loose(expected);
      return actual.some((a) => {
        const l = loose(a);
        return l === want || l.endsWith(want) && /^label/.test(l);
      });
    }
    case "nonEmpty":
      return Array.isArray(actual) ? actual.length > 0 : !!actual;
    case "exists":
      return actual !== undefined && actual !== null && actual !== "";
    case "missing":
      return actual === undefined || actual === null || actual === "";
    case "gt":
      return asNumberOrDate(actual) > asNumberOrDate(expected);
    case "gte":
      return asNumberOrDate(actual) >= asNumberOrDate(expected);
    case "lt":
      return asNumberOrDate(actual) < asNumberOrDate(expected);
    case "lte":
      return asNumberOrDate(actual) <= asNumberOrDate(expected);
    case "after":
      return Date.parse(stringify(actual)) > Date.parse(stringify(expected));
    case "before":
      return Date.parse(stringify(actual)) < Date.parse(stringify(expected));
    case "newerThan":
      return Date.parse(stringify(actual)) >= relativeCutoff(stringify(expected));
    case "olderThan":
      return Date.parse(stringify(actual)) < relativeCutoff(stringify(expected));
  }
}

// Gmail-style "from:alice is:unread -label:promotions quarterly report"
export function parseQuery(q: string): { neg: boolean; key?: string; value: string }[] {
  const out: { neg: boolean; key?: string; value: string }[] = [];
  const re = /(-)?(?:([a-zA-Z_]+):)?(?:"([^"]*)"|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) {
    const value = m[3] ?? m[4] ?? "";
    if (!m[2] && (value === "AND" || value === "OR")) continue;
    out.push({ neg: !!m[1], key: m[2]?.toLowerCase(), value });
  }
  return out;
}

function applyQuery(rows: Rec[], ql: QueryLanguage, ctx: Ctx): Rec[] {
  const q = evaluate(ql.input, ctx);
  const tokens = typeof q === "string" ? parseQuery(q) : [];
  const mentioned = new Set(tokens.map((t) => (t.key ? `${t.key}:${t.value.toLowerCase()}` : "")));

  let out = rows;
  if (ql.defaultExclude && !ql.defaultExclude.unless.some((u) => mentioned.has(u.toLowerCase()))) {
    const { field, values } = ql.defaultExclude;
    out = out.filter((r) => {
      const v = getPath(r, field);
      return !(Array.isArray(v) && v.some((x) => values.includes(String(x))));
    });
  }
  for (const t of tokens) {
    let pred: (r: Rec) => boolean;
    const spec = t.key ? ql.operators[`${t.key}:${t.value.toLowerCase()}`] ?? ql.operators[t.key] : undefined;
    if (spec) {
      const fields = Array.isArray(spec.field) ? spec.field : [spec.field];
      const expected = spec.value !== undefined ? spec.value : t.value;
      pred = (r) => fields.some((f) => matches(getPath(r, f), spec.op ?? "contains", expected));
    } else {
      const text = (t.key ? `${t.key}:${t.value}` : t.value).toLowerCase();
      pred = (r) => ql.textFields.some((f) => norm(getPath(r, f)).includes(text));
    }
    out = out.filter((r) => pred(r) !== t.neg);
  }
  return out;
}

const HS_OPS: Record<string, (a: unknown, f: Record<string, unknown>) => boolean> = {
  EQ: (a, f) => matches(a, "eq", f.value),
  NEQ: (a, f) => matches(a, "ne", f.value),
  LT: (a, f) => matches(a, "lt", f.value),
  LTE: (a, f) => matches(a, "lte", f.value),
  GT: (a, f) => matches(a, "gt", f.value),
  GTE: (a, f) => matches(a, "gte", f.value),
  BETWEEN: (a, f) => matches(a, "gte", f.value) && matches(a, "lte", f.highValue),
  IN: (a, f) => matches(a, "in", f.values ?? []),
  NOT_IN: (a, f) => !matches(a, "in", f.values ?? []),
  HAS_PROPERTY: (a) => matches(a, "exists", null),
  NOT_HAS_PROPERTY: (a) => !matches(a, "exists", null),
  CONTAINS_TOKEN: (a, f) => tokenMatch(a, f.value),
  NOT_CONTAINS_TOKEN: (a, f) => !tokenMatch(a, f.value),
};

function tokenMatch(actual: unknown, pattern: unknown): boolean {
  const p = norm(pattern);
  if (!p.includes("*")) return norm(actual).split(/[^a-z0-9@.]+/).includes(p) || norm(actual).includes(p);
  const re = new RegExp("^" + p.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return re.test(norm(actual));
}

function applyFilterGroups(rows: Rec[], groups: unknown[], prefix: string): Rec[] {
  for (const g of groups) {
    for (const f of ((g as Rec)?.filters as Rec[]) ?? []) {
      const op = String(f.operator ?? "EQ").toUpperCase();
      if (!HS_OPS[op]) throw new ToolError(`Unsupported filter operator "${f.operator}"`);
    }
  }
  return rows.filter((r) =>
    groups.some((g) =>
      (((g as Rec)?.filters as Rec[]) ?? []).every((f) => {
        const field = prefix + String(f.propertyName);
        return HS_OPS[String(f.operator ?? "EQ").toUpperCase()](getPath(r, field), f);
      }),
    ),
  );
}

function applySort(rows: Rec[], s: NonNullable<ListHandler["sort"]>, ctx: Ctx): Rec[] {
  const prefix = s.fieldPrefix ?? "";
  let keys: { field: string; dir: number }[] = [];
  const input = s.input ? evaluate(s.input, ctx) : undefined;
  if (typeof input === "string" && input) {
    keys = [{ field: prefix + input.replace(/^-/, ""), dir: input.startsWith("-") ? -1 : 1 }];
  } else if (Array.isArray(input) && input.length) {
    keys = input.map((x) => {
      if (typeof x === "string") return { field: prefix + x.replace(/^-/, ""), dir: x.startsWith("-") ? -1 : 1 };
      const o = x as Rec;
      const d = String(o.direction ?? "ASCENDING").toUpperCase();
      return { field: prefix + String(o.propertyName ?? o.field), dir: d.startsWith("DESC") ? -1 : 1 };
    });
  } else if (s.default) {
    keys = [{ field: s.default.field, dir: s.default.direction === "desc" ? -1 : 1 }];
  }
  if (!keys.length) return rows;
  return rows.slice().sort((a, b) => {
    for (const k of keys) {
      const c = compare(getPath(a, k.field), getPath(b, k.field));
      if (c) return c * k.dir;
    }
    return 0;
  });
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null || a === "") return 1;
  if (b === undefined || b === null || b === "") return -1;
  const na = Number(a), nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb) && typeof a !== "boolean") return na - nb;
  return String(a).localeCompare(String(b));
}

function project(r: Rec, p: Projection, ctx: Ctx): Rec {
  let fields = evaluate(p.input, ctx);
  if (typeof fields === "string") fields = fields.split(",").map((s) => s.trim()).filter(Boolean);
  if (!Array.isArray(fields) || !fields.length) return r;
  const keep = new Set(fields.map(String));
  const src = (p.under ? getPath(r, p.under) : r) as Rec | undefined;
  if (!src || typeof src !== "object") return r;
  const picked: Rec = {};
  for (const k of Object.keys(src)) if (keep.has(k)) picked[k] = src[k];
  for (const k of keep) if (!(k in picked)) picked[k] = null;
  return p.under ? { ...r, [p.under]: picked } : picked;
}

// ---------------------------------------------------------------- get / create / update / delete

function items(each: string | undefined, ctx: Ctx): unknown[] | null {
  if (!each) return null;
  const v = evaluate(each, ctx);
  if (!Array.isArray(v)) throw new ToolError(`Expected a list for ${each}`);
  return v;
}

async function runGet(h: GetHandler, ctx: Ctx, store: Store) {
  const { records } = await collection(store, h.collection, ctx);
  const idField = h.idField ?? "id";
  const find = (c: Ctx) => {
    const id = stringify(render(h.id, c));
    const rec = records.find((r) => stringify(r[idField]) === id);
    return { id, rec: rec && h.project ? project(rec, h.project, c) : rec };
  };
  const list = items(h.each, ctx);
  if (list) {
    const results: Rec[] = [];
    const errors: Rec[] = [];
    for (const item of list) {
      const { id, rec } = find({ ...ctx, item });
      if (rec) results.push(rec);
      else errors.push({ status: "error", category: "OBJECT_NOT_FOUND", message: notFoundMsg(h.notFound, ctx, id), context: { ids: [id] } });
    }
    const rctx = { ...ctx, results, errors };
    return h.response !== undefined ? render(h.response, rctx) : { results, ...(errors.length ? { errors } : {}) };
  }
  const { id, rec } = find(ctx);
  if (!rec) throw new ToolError(notFoundMsg(h.notFound, ctx, id));
  return h.response !== undefined ? render(h.response, { ...ctx, result: rec }) : rec;
}

function notFoundMsg(tpl: string | undefined, ctx: Ctx, id: string): string {
  return String(render(tpl ?? "No record found with id {{id}}", { ...ctx, id }));
}

function newId(strategy: IdStrategy | undefined, records: Rec[], idField: string): string {
  const s = strategy ?? { kind: "numeric", length: 11 };
  const prefix = s.prefix ?? "";
  let id: string;
  switch (s.kind) {
    case "uuid":
      id = crypto.randomUUID();
      break;
    case "hex":
      id = [...crypto.getRandomValues(new Uint8Array(Math.ceil((s.length ?? 16) / 2)))]
        .map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, s.length ?? 16);
      break;
    case "sequence": {
      let max = 0;
      for (const r of records) {
        const m = /(\d+)$/.exec(stringify(r[idField]));
        if (m) max = Math.max(max, Number(m[1]));
      }
      return prefix + (max + 1);
    }
    default: {
      const n = s.length ?? 11;
      id = String(1 + Math.floor(Math.random() * 9));
      while (id.length < n) id += Math.floor(Math.random() * 10);
    }
  }
  return prefix + id;
}

async function runCreate(h: CreateHandler, ctx: Ctx, store: Store) {
  const { name, records } = await collection(store, h.collection, ctx);
  const idField = h.idField ?? "id";
  const make = (c: Ctx): Rec => {
    const id = newId(h.idStrategy, records, idField);
    const rec = render(h.record, { ...c, newId: id }) as Rec;
    if (rec[idField] === undefined) rec[idField] = id;
    if (h.position === "start") records.unshift(rec);
    else records.push(rec);
    return rec;
  };
  const list = items(h.each, ctx);
  const results = list ? list.map((item) => make({ ...ctx, item })) : [make(ctx)];
  await store.save(name, records);
  if (list) return h.response !== undefined ? render(h.response, { ...ctx, results }) : { status: "COMPLETE", results };
  return h.response !== undefined ? render(h.response, { ...ctx, result: results[0] }) : results[0];
}

function deepMerge(target: Rec, patch: Rec): Rec {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object" && !Array.isArray(target[k])) {
      deepMerge(target[k] as Rec, v as Rec);
    } else target[k] = v;
  }
  return target;
}

async function runUpdate(h: UpdateHandler, ctx: Ctx, store: Store) {
  const { name, records } = await collection(store, h.collection, ctx);
  const idField = h.idField ?? "id";
  const apply = (c: Ctx): Rec => {
    const id = stringify(render(h.id, c));
    const rec = records.find((r) => stringify(r[idField]) === id);
    if (!rec) throw new ToolError(notFoundMsg(h.notFound, c, id));
    const rc = { ...c, record: rec };
    if (h.patch !== undefined) deepMerge(rec, (render(h.patch, rc) ?? {}) as Rec);
    for (const op of h.arrayOps ?? []) {
      const cur = Array.isArray(getPath(rec, op.field)) ? (getPath(rec, op.field) as unknown[]).slice() : [];
      const add = render(op.add, rc), remove = render(op.remove, rc);
      for (const a of Array.isArray(add) ? add : add != null ? [add] : []) if (!cur.includes(a)) cur.push(a);
      const rm = new Set((Array.isArray(remove) ? remove : remove != null ? [remove] : []).map(String));
      setPath(rec, op.field, cur.filter((x) => !rm.has(String(x))));
    }
    return rec;
  };
  const list = items(h.each, ctx);
  const results = list ? list.map((item) => apply({ ...ctx, item })) : [apply(ctx)];
  await store.save(name, records);
  if (list) return h.response !== undefined ? render(h.response, { ...ctx, results }) : { status: "COMPLETE", results };
  return h.response !== undefined ? render(h.response, { ...ctx, result: results[0] }) : results[0];
}

function setPath(obj: Rec, path: string, value: unknown) {
  const parts = path.split(".");
  let cur = obj;
  for (const p of parts.slice(0, -1)) {
    if (!cur[p] || typeof cur[p] !== "object") cur[p] = {};
    cur = cur[p] as Rec;
  }
  cur[parts[parts.length - 1]] = value;
}

async function runDelete(h: DeleteHandler, ctx: Ctx, store: Store) {
  const { name, records } = await collection(store, h.collection, ctx);
  const idField = h.idField ?? "id";
  const id = stringify(render(h.id, ctx));
  const idx = records.findIndex((r) => stringify(r[idField]) === id);
  if (idx < 0) throw new ToolError(notFoundMsg(h.notFound, ctx, id));
  const [removed] = records.splice(idx, 1);
  await store.save(name, records);
  return h.response !== undefined ? render(h.response, { ...ctx, result: removed, id }) : { id, deleted: true };
}

/** Render seed fixtures for a user (relative dates, the user's own address, etc). */
export function seedCollections(service: ServiceDef, user: MockUser): Record<string, Rec[]> {
  const ctx = baseCtx(service, user, {});
  const out: Record<string, Rec[]> = {};
  for (const [name, recs] of Object.entries(service.data)) out[name] = render(recs, ctx) as Rec[];
  return out;
}
