/**
 * LogHub: a single SQLite-backed Durable Object holding recent request logs for every test email.
 * Retention: 48h, at most MAX_ROWS rows overall; unattributed traffic is kept for 6h.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../types";
import type { LogEvent } from "./capture";
import { castVote, likeCount, recordVisit, visitorCount, initInsightTables, pruneUsage, pseudonym, readStats, recordToolCall, type Stats, type VoteResult } from "../insights/db";

const RETAIN_MS = 48 * 3_600_000;
const UNATTRIBUTED_MS = 6 * 3_600_000;
const MAX_ROWS = 50_000;

export interface EventSummary {
  id: number;
  ts: number;
  conn: string | null;
  service: string | null;
  clientId: string | null;
  clientLabel: string | null;
  method: string;
  host: string;
  path: string;
  status: number;
  durationMs: number;
  summary: string;
  isError: boolean;
}

export interface Connection {
  conn: string;
  service: string | null;
  clientId: string | null;
  clientLabel: string | null;
  requests: number;
  errors: number;
  firstSeen: number;
  lastSeen: number;
}

const connKey = (service: string | null, clientId: string | null, owner: string) => `${service ?? "?"}|${clientId ?? "?"}|${owner}`;

type Row = Record<string, SqlStorageValue>;

function toSummary(r: Row): EventSummary {
  return {
    id: Number(r.id), ts: Number(r.ts), conn: (r.conn as string) ?? null, service: (r.service as string) ?? null,
    clientId: (r.client_id as string) ?? null, clientLabel: (r.client_label as string) ?? null,
    method: String(r.method), host: String(r.host), path: String(r.path), status: Number(r.status),
    durationMs: Number(r.duration), summary: String(r.summary), isError: !!r.is_error,
  };
}

const SUMMARY_COLS = "id, ts, conn, service, client_id, client_label, method, host, path, status, duration, summary, is_error";

export class LogHub extends DurableObject<Env> {
  private inserts = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, owner TEXT, conn TEXT, service TEXT,
      client_id TEXT, client_label TEXT, flow TEXT, method TEXT, host TEXT, path TEXT, status INTEGER,
      duration INTEGER, summary TEXT, is_error INTEGER, detail TEXT)`);
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS events_owner ON events(owner, id)");
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS events_flow ON events(flow)");
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS events_client ON events(client_id)");
    initInsightTables(ctx.storage.sql);
  }

  async record(ev: LogEvent): Promise<void> {
    // Year-long usage counters: one per tool call, keyed by a pseudonym of the test email.
    const calls = ev.summary.split(", ").filter((x) => x.startsWith("tools/call"));
    if (ev.owner && ev.service && calls.length) {
      const owner = await pseudonym(this.env.JWT_SECRET, ev.owner);
      for (const c of calls) recordToolCall(this.ctx.storage.sql, ev.service, ev.clientLabel ?? "Unknown client", owner, c.endsWith("(error)"));
    }
    this.recordEvent(ev);
  }

  private recordEvent(ev: LogEvent): void {
    const sql = this.ctx.storage.sql;
    const conn = ev.owner ? connKey(ev.service, ev.clientId, ev.owner) : null;
    sql.exec(
      `INSERT INTO events (ts, owner, conn, service, client_id, client_label, flow, method, host, path, status, duration, summary, is_error, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ev.ts, ev.owner, conn, ev.service, ev.clientId, ev.clientLabel, ev.flow, ev.method, ev.host, ev.path,
      ev.status, ev.durationMs, ev.summary, ev.isError ? 1 : 0, JSON.stringify(ev.detail),
    );
    if (ev.owner && conn) {
      // Attach earlier anonymous steps of the same flow (sign-in page) and, for DCR clients whose
      // client_id is unique per registration, the registration itself.
      if (ev.flow) {
        sql.exec("UPDATE events SET owner = ?, conn = ?, service = COALESCE(service, ?) WHERE flow = ? AND owner IS NULL", ev.owner, conn, ev.service, ev.flow);
      }
      if (ev.clientId?.startsWith("dcr.")) {
        sql.exec("UPDATE events SET owner = ?, conn = ?, service = COALESCE(service, ?), client_label = ? WHERE client_id = ? AND owner IS NULL", ev.owner, conn, ev.service, ev.clientLabel, ev.clientId);
      }
    }
    if (++this.inserts % 100 === 1) this.prune();
  }

  private prune() {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM events WHERE ts < ?", now - RETAIN_MS);
    sql.exec("DELETE FROM events WHERE owner IS NULL AND ts < ?", now - UNATTRIBUTED_MS);
    sql.exec("DELETE FROM events WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?)", MAX_ROWS);
    pruneUsage(sql);
  }

  connections(owner: string): Connection[] {
    return this.ctx.storage.sql
      .exec(
        `SELECT conn, MAX(service) AS service, MAX(client_id) AS client_id, MAX(client_label) AS client_label,
                COUNT(*) AS requests, SUM(is_error) AS errors, MIN(ts) AS first_seen, MAX(ts) AS last_seen
         FROM events WHERE owner = ? GROUP BY conn ORDER BY last_seen DESC`,
        owner,
      )
      .toArray()
      .map((r) => ({
        conn: String(r.conn), service: (r.service as string) ?? null, clientId: (r.client_id as string) ?? null,
        clientLabel: (r.client_label as string) ?? null, requests: Number(r.requests), errors: Number(r.errors ?? 0),
        firstSeen: Number(r.first_seen), lastSeen: Number(r.last_seen),
      }));
  }

  /** scope "mine": the owner's events (optionally one connection); "unattributed": anonymous traffic from everyone. */
  events(opts: { owner: string; scope: "mine" | "unattributed"; conn?: string; since?: number; before?: number; limit?: number }): EventSummary[] {
    const where: string[] = [];
    const args: SqlStorageValue[] = [];
    if (opts.scope === "unattributed") where.push("owner IS NULL");
    else {
      where.push("owner = ?");
      args.push(opts.owner);
      if (opts.conn) {
        where.push("conn = ?");
        args.push(opts.conn);
      }
    }
    if (opts.since) {
      where.push("id > ?");
      args.push(opts.since);
    }
    if (opts.before) {
      where.push("id < ?");
      args.push(opts.before);
    }
    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    return this.ctx.storage.sql
      .exec(`SELECT ${SUMMARY_COLS} FROM events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ${limit}`, ...args)
      .toArray()
      .map(toSummary);
  }

  /** Full event including headers/bodies; visible to its owner, or to anyone if unattributed. */
  event(id: number, owner: string): (EventSummary & { detail: unknown }) | null {
    const rows = this.ctx.storage.sql
      .exec(`SELECT ${SUMMARY_COLS}, detail FROM events WHERE id = ? AND (owner = ? OR owner IS NULL)`, id, owner)
      .toArray();
    if (!rows.length) return null;
    return { ...toSummary(rows[0]), detail: JSON.parse(String(rows[0].detail)) };
  }

  async visit(v: { visitor: string; network: string }): Promise<number> {
    const day = new Date().toISOString().slice(0, 10);
    return recordVisit(
      this.ctx.storage.sql,
      await pseudonym(this.env.JWT_SECRET, `visitor:${v.visitor}`),
      await pseudonym(this.env.JWT_SECRET, `net:${v.network}:${day}`),
    );
  }

  visitors(): number {
    return visitorCount(this.ctx.storage.sql);
  }

  likes(): number {
    return likeCount(this.ctx.storage.sql);
  }

  async vote(v: { voter: string; network: string; vote: 1 | 0; page: string; email?: string }): Promise<VoteResult & { likes?: number }> {
    const day = new Date().toISOString().slice(0, 10);
    const r = castVote(this.ctx.storage.sql, {
      voter: await pseudonym(this.env.JWT_SECRET, `voter:${v.voter}`),
      networkDay: await pseudonym(this.env.JWT_SECRET, `net:${v.network}:${day}`),
      vote: v.vote,
      page: v.page,
      ownerHash: v.email ? await pseudonym(this.env.JWT_SECRET, v.email) : undefined,
    });
    return r.ok ? { ...r, likes: likeCount(this.ctx.storage.sql) } : r;
  }

  stats(days: number): Stats {
    return readStats(this.ctx.storage.sql, days);
  }

  clear(owner: string): number {
    return this.ctx.storage.sql.exec("DELETE FROM events WHERE owner = ?", owner).rowsWritten;
  }
}
