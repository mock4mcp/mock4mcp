/**
 * A deliberately tiny template language for service configs.
 *
 *  - A string that is exactly "{{ expr }}" evaluates to the raw value (object, array, number…).
 *  - Otherwise every "{{ expr }}" inside a string is interpolated as text.
 *  - { "$map": "expr", "as": "m", "to": <template> } maps over an array.
 *  - { "$if": "expr", "then": <template>, "else": <template> } picks a branch.
 *  - Object keys whose value renders to `undefined` are dropped.
 *
 * Expressions:  path.to.value | 'literal' | 42 | true | null | fn(arg, ...) | a ?? b ?? c
 */

export type Ctx = Record<string, unknown>;
type Fn = (...args: unknown[]) => unknown;

const DAY = 86_400_000;

function randomDigits(n: number): string {
  let s = String(1 + Math.floor(Math.random() * 9));
  while (s.length < n) s += Math.floor(Math.random() * 10);
  return s;
}
function randomHex(n: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(n / 2)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, n);
}

export const FUNCTIONS: Record<string, Fn> = {
  now: () => new Date().toISOString(),
  nowMs: () => String(Date.now()),
  nowSec: () => String(Math.floor(Date.now() / 1000)),
  /** Seconds since epoch for a moment n hours ago, e.g. Slack message ts. */
  secAgo: (hours) => String(Math.floor((Date.now() - Number(hours) * 3_600_000) / 1000)),
  /** ISO timestamp for today+days at hour:minute UTC, e.g. dayAt(1, 15, 30). */
  dayAt: (days, hour, minute) => {
    const d = new Date(Date.now() + Number(days ?? 0) * DAY);
    d.setUTCHours(Number(hour ?? 0), Number(minute ?? 0), 0, 0);
    return d.toISOString();
  },
  /** First element of a list whose field equals value. */
  find: (list, field, value) => (Array.isArray(list) ? list.find((x) => String(getPath(x, String(field))) === String(value)) : undefined),
  /** List without the elements whose field equals value. */
  reject: (list, field, value) => (Array.isArray(list) ? list.filter((x) => String(getPath(x, String(field))) !== String(value)) : list),
  /** Read a (dotted) field from an object: get(first(results), 'type'). */
  get: (obj, path) => getPath(obj, String(path)),
  /** Copy of list with setField=setValue on elements where matchField equals matchValue. */
  mapSet: (list, matchField, matchValue, setField, setValue) =>
    Array.isArray(list)
      ? list.map((x) => (x && String(getPath(x, String(matchField))) === String(matchValue) ? { ...x, [String(setField)]: setValue } : x))
      : list,
  /** Integer arithmetic helpers for templates. */
  add: (a, b) => Number(a ?? 0) + Number(b ?? 0),
  daysAgo: (n) => new Date(Date.now() - Number(n) * DAY).toISOString(),
  hoursAgo: (n) => new Date(Date.now() - (Number(n) * DAY) / 24).toISOString(),
  daysFromNow: (n) => new Date(Date.now() + Number(n) * DAY).toISOString(),
  dateOnly: (iso) => String(iso ?? "").slice(0, 10),
  ms: (iso) => String(Date.parse(String(iso))),
  uuid: () => crypto.randomUUID(),
  hex: (n) => randomHex(Number(n ?? 16)),
  digits: (n) => randomDigits(Number(n ?? 9)),
  len: (v) => (Array.isArray(v) || typeof v === "string" ? v.length : 0),
  join: (v, sep) => (Array.isArray(v) ? v.join(sep === undefined ? ", " : String(sep)) : v ?? ""),
  split: (v, sep) => (typeof v === "string" ? v.split(String(sep ?? ",")).map((s) => s.trim()).filter(Boolean) : v),
  toArray: (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]),
  lower: (v) => String(v ?? "").toLowerCase(),
  /** Strip the given characters (default whitespace) from both ends. */
  trim: (v, chars) => {
    if (v === undefined || v === null) return v;
    const c = chars === undefined ? " \t\n" : String(chars);
    let s = String(v);
    while (s && c.includes(s[0])) s = s.slice(1);
    while (s && c.includes(s[s.length - 1])) s = s.slice(0, -1);
    return s;
  },
  replace: (v, from, to) => (v === undefined || v === null ? v : String(v).split(String(from)).join(String(to ?? ""))),
  upper: (v) => String(v ?? "").toUpperCase(),
  truncate: (v, n) => {
    const s = String(v ?? "");
    const max = Number(n ?? 100);
    return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
  },
  concat: (...vals) => vals.flatMap((v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])),
  json: (v) => JSON.stringify(v),
  number: (v) => (v === undefined || v === null || v === "" ? undefined : Number(v)),
  string: (v) => (v === undefined || v === null ? undefined : String(v)),
  eq: (a, b) => a === b,
  not: (v) => !v,
  first: (v) => (Array.isArray(v) ? v[0] : v),
  gt: (a, b) => Number(a) > Number(b),
  /** obj('k1', v1, 'k2', v2) builds an object; undefined values are skipped. */
  obj: (...kv) => {
    const out: Record<string, unknown> = {};
    for (let i = 0; i + 1 < kv.length; i += 2) if (kv[i + 1] !== undefined) out[String(kv[i])] = kv[i + 1];
    return out;
  },
  /** Shallow merge of objects, later ones win. */
  merge: (...objs) => Object.assign({}, ...objs.filter((o) => o && typeof o === "object")),
  pick: (obj, ...keys) => {
    if (!obj || typeof obj !== "object") return obj;
    const out: Record<string, unknown> = {};
    for (const k of keys.flat().map(String)) if (k in (obj as object)) out[String(k)] = (obj as Record<string, unknown>)[String(k)];
    return out;
  },
};

// ---------------------------------------------------------------- parser

type Node =
  | { k: "lit"; v: unknown }
  | { k: "path"; parts: string[] }
  | { k: "call"; name: string; args: Node[] }
  | { k: "coalesce"; items: Node[] };

const cache = new Map<string, Node>();

export function parse(src: string): Node {
  const hit = cache.get(src);
  if (hit) return hit;
  let i = 0;
  const s = src;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const err = (m: string) => new Error(`Template expression "${src}": ${m} at ${i}`);

  function primary(): Node {
    ws();
    const c = s[i];
    if (c === "'" || c === '"') {
      const q = c;
      let out = "";
      i++;
      while (i < s.length && s[i] !== q) {
        if (s[i] === "\\") i++;
        out += s[i++];
      }
      if (s[i] !== q) throw err("unterminated string");
      i++;
      return { k: "lit", v: out };
    }
    if (c === "[") {
      // array literal of expressions
      i++;
      const items: Node[] = [];
      ws();
      if (s[i] === "]") {
        i++;
        return { k: "call", name: "concat", args: [] };
      }
      for (;;) {
        items.push(coalesce());
        ws();
        if (s[i] === ",") { i++; continue; }
        if (s[i] === "]") { i++; break; }
        throw err("expected , or ]");
      }
      return { k: "call", name: "__array", args: items };
    }
    const num = /^-?\d+(\.\d+)?/.exec(s.slice(i));
    if (num) {
      i += num[0].length;
      return { k: "lit", v: Number(num[0]) };
    }
    const id = /^[A-Za-z_$][\w$]*(\.[\w$-]+|\[\d+\])*/.exec(s.slice(i));
    if (!id) throw err("unexpected token");
    i += id[0].length;
    const word = id[0];
    if (word === "true") return { k: "lit", v: true };
    if (word === "false") return { k: "lit", v: false };
    if (word === "null") return { k: "lit", v: null };
    if (word === "undefined") return { k: "lit", v: undefined };
    ws();
    if (s[i] === "(") {
      i++;
      const args: Node[] = [];
      ws();
      if (s[i] === ")") i++;
      else
        for (;;) {
          args.push(coalesce());
          ws();
          if (s[i] === ",") { i++; continue; }
          if (s[i] === ")") { i++; break; }
          throw err("expected , or )");
        }
      return { k: "call", name: word, args };
    }
    const parts = word.replace(/\[(\d+)\]/g, ".$1").split(".");
    return { k: "path", parts };
  }

  function coalesce(): Node {
    const items = [primary()];
    for (;;) {
      ws();
      if (s.startsWith("??", i)) {
        i += 2;
        items.push(primary());
      } else break;
    }
    return items.length === 1 ? items[0] : { k: "coalesce", items };
  }

  const node = coalesce();
  ws();
  if (i !== s.length) throw err("trailing input");
  cache.set(src, node);
  return node;
}

function evalNode(n: Node, ctx: Ctx): unknown {
  switch (n.k) {
    case "lit":
      return n.v;
    case "path":
      return getPath(ctx, n.parts);
    case "coalesce":
      for (const item of n.items) {
        const v = evalNode(item, ctx);
        if (v !== undefined && v !== null) return v;
      }
      return undefined;
    case "call": {
      const args = n.args.map((a) => evalNode(a, ctx));
      if (n.name === "__array") return args;
      const fn = FUNCTIONS[n.name];
      if (!fn) throw new Error(`Unknown template function ${n.name}()`);
      return fn(...args);
    }
  }
}

export function getPath(obj: unknown, parts: string[] | string): unknown {
  const ps = typeof parts === "string" ? parts.split(".") : parts;
  let cur: unknown = obj;
  for (const p of ps) {
    if (cur === undefined || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export function evaluate(expr: string, ctx: Ctx): unknown {
  return evalNode(parse(expr), ctx);
}

const WHOLE = /^\{\{\s*([\s\S]+?)\s*\}\}$/;
const PART = /\{\{\s*([\s\S]+?)\s*\}\}/g;

export function render(t: unknown, ctx: Ctx): unknown {
  if (typeof t === "string") {
    const whole = WHOLE.exec(t);
    if (whole && !whole[1].includes("{{")) return evaluate(whole[1], ctx);
    if (!t.includes("{{")) return t;
    return t.replace(PART, (_, e: string) => {
      const v = evaluate(e, ctx);
      return v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    });
  }
  if (Array.isArray(t)) return t.map((x) => render(x, ctx)).filter((x) => x !== undefined);
  if (t && typeof t === "object") {
    const o = t as Record<string, unknown>;
    if ("$map" in o) {
      const src = evaluate(String(o.$map), ctx);
      if (!Array.isArray(src)) return [];
      const as = String(o.as ?? "it");
      return src.map((it, index) => render(o.to, { ...ctx, [as]: it, index }));
    }
    if ("$if" in o) {
      const cond = evaluate(String(o.$if), ctx);
      const branch = cond ? o.then : o.else;
      return branch === undefined ? undefined : render(branch, ctx);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) {
      const r = render(v, ctx);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return t;
}
