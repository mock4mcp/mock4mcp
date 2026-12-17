/**
 * Long-lived, privacy-preserving usage counters and feedback votes. Stored next to the request log
 * in the LogHub Durable Object, but kept for a year (the raw log is kept for only 48h).
 *
 * Emails and IPs are never stored here: only keyed HMACs that can't be reversed without JWT_SECRET.
 */

const USAGE_RETENTION_DAYS = 400;
/** Max distinct voters from one network per day: stops cookie-clearing scripts behind one IP. */
export const VOTES_PER_NETWORK_PER_DAY = 3;

/** Max new visitor ids counted per network per day, so a script can't inflate the count. */
export const NEW_VISITORS_PER_NETWORK_PER_DAY = 20;

export function initInsightTables(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS visitors (
    id TEXT PRIMARY KEY, network_day TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS visitors_network ON visitors(network_day)");
  sql.exec("CREATE INDEX IF NOT EXISTS visitors_first ON visitors(first_seen)");
  sql.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
    day TEXT NOT NULL, service TEXT NOT NULL, client TEXT NOT NULL, owner TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, service, client, owner))`);
  sql.exec(`CREATE TABLE IF NOT EXISTS feedback (
    voter TEXT PRIMARY KEY, network_day TEXT NOT NULL, vote INTEGER NOT NULL, page TEXT,
    connected INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS feedback_network ON feedback(network_day)");
}

export const today = () => new Date().toISOString().slice(0, 10);

export function recordToolCall(sql: SqlStorage, service: string, client: string, ownerHash: string, isError: boolean) {
  sql.exec(
    `INSERT INTO usage_daily (day, service, client, owner, calls, errors) VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT (day, service, client, owner) DO UPDATE SET calls = calls + 1, errors = errors + excluded.errors`,
    today(), service, client, ownerHash, isError ? 1 : 0,
  );
}

export function pruneUsage(sql: SqlStorage) {
  const cutoff = new Date(Date.now() - USAGE_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  sql.exec("DELETE FROM usage_daily WHERE day < ?", cutoff);
}

export type VoteResult = { ok: true; changed: boolean } | { ok: false; reason: string };

/** vote: 1 = like, 0 = un-like (row kept so per-network caps still apply), -1 = legacy thumbs-down. */
export function castVote(sql: SqlStorage, v: { voter: string; networkDay: string; vote: 1 | 0 | -1; page: string; ownerHash?: string }): VoteResult {
  const existing = sql.exec("SELECT vote FROM feedback WHERE voter = ?", v.voter).toArray()[0];
  if (!existing) {
    const n = Number(sql.exec("SELECT COUNT(*) AS n FROM feedback WHERE network_day = ?", v.networkDay).one().n);
    if (n >= VOTES_PER_NETWORK_PER_DAY) return { ok: false, reason: "Too many votes from this network today" };
  }
  const connected = v.ownerHash ? Number(sql.exec("SELECT COUNT(*) AS n FROM usage_daily WHERE owner = ?", v.ownerHash).one().n) > 0 : false;
  sql.exec(
    `INSERT INTO feedback (voter, network_day, vote, page, connected, ts) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (voter) DO UPDATE SET vote = excluded.vote, page = excluded.page, connected = MAX(connected, excluded.connected), ts = excluded.ts`,
    v.voter, v.networkDay, v.vote, v.page.slice(0, 100), connected ? 1 : 0, Date.now(),
  );
  return { ok: true, changed: !!existing };
}

/** Record a visit from a (pseudonymous) browser id. Returns the all-time unique visitor count. */
export function recordVisit(sql: SqlStorage, id: string, networkDay: string): number {
  const now = Date.now();
  const seen = sql.exec("SELECT 1 FROM visitors WHERE id = ?", id).toArray().length > 0;
  if (seen) sql.exec("UPDATE visitors SET last_seen = ? WHERE id = ?", now, id);
  else {
    const n = Number(sql.exec("SELECT COUNT(*) AS n FROM visitors WHERE network_day = ?", networkDay).one().n);
    if (n < NEW_VISITORS_PER_NETWORK_PER_DAY) {
      sql.exec("INSERT INTO visitors (id, network_day, first_seen, last_seen) VALUES (?, ?, ?, ?)", id, networkDay, now, now);
    }
  }
  return visitorCount(sql);
}

export function visitorCount(sql: SqlStorage): number {
  return Number(sql.exec("SELECT COUNT(*) AS n FROM visitors").one().n ?? 0);
}

export function likeCount(sql: SqlStorage): number {
  return Number(sql.exec("SELECT COUNT(*) AS n FROM feedback WHERE vote = 1").one().n ?? 0);
}

export interface Stats {
  days: number;
  totals: { users: number; connections: number; calls: number; errors: number };
  visitors: { allTime: number; newInPeriod: number; activeInPeriod: number };
  byClient: { client: string; users: number; connections: number; calls: number }[];
  byService: { service: string; users: number; calls: number; errors: number }[];
  daily: { day: string; users: number; calls: number }[];
  feedback: { up: number; down: number; upConnected: number; downConnected: number; recent: { day: string; up: number; down: number }[] };
}

export function readStats(sql: SqlStorage, days: number): Stats {
  const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const num = (v: SqlStorageValue) => Number(v ?? 0);
  const t = sql.exec(
    `SELECT COUNT(DISTINCT owner) AS users, COUNT(DISTINCT service || '|' || client || '|' || owner) AS connections,
            SUM(calls) AS calls, SUM(errors) AS errors FROM usage_daily WHERE day >= ?`, since,
  ).one();
  const byClient = sql.exec(
    `SELECT client, COUNT(DISTINCT owner) AS users, COUNT(DISTINCT service || '|' || owner) AS connections, SUM(calls) AS calls
     FROM usage_daily WHERE day >= ? GROUP BY client ORDER BY users DESC, calls DESC`, since,
  ).toArray().map((r) => ({ client: String(r.client), users: num(r.users), connections: num(r.connections), calls: num(r.calls) }));
  const byService = sql.exec(
    `SELECT service, COUNT(DISTINCT owner) AS users, SUM(calls) AS calls, SUM(errors) AS errors
     FROM usage_daily WHERE day >= ? GROUP BY service ORDER BY users DESC, calls DESC`, since,
  ).toArray().map((r) => ({ service: String(r.service), users: num(r.users), calls: num(r.calls), errors: num(r.errors) }));
  const daily = sql.exec(
    `SELECT day, COUNT(DISTINCT owner) AS users, SUM(calls) AS calls FROM usage_daily WHERE day >= ? GROUP BY day ORDER BY day`, since,
  ).toArray().map((r) => ({ day: String(r.day), users: num(r.users), calls: num(r.calls) }));
  const sinceMs = Date.parse(since);
  const fb = sql.exec(
    `SELECT SUM(vote = 1) AS up, SUM(vote = -1) AS down, SUM(vote = 1 AND connected = 1) AS upc, SUM(vote = -1 AND connected = 1) AS downc
     FROM feedback WHERE ts >= ?`, sinceMs,
  ).one();
  const recent = sql.exec(
    `SELECT date(ts / 1000, 'unixepoch') AS day, SUM(vote = 1) AS up, SUM(vote = -1) AS down FROM feedback WHERE ts >= ? GROUP BY day ORDER BY day`, sinceMs,
  ).toArray().map((r) => ({ day: String(r.day), up: num(r.up), down: num(r.down) }));
  return {
    days,
    totals: { users: num(t.users), connections: num(t.connections), calls: num(t.calls), errors: num(t.errors) },
    visitors: {
      allTime: visitorCount(sql),
      newInPeriod: Number(sql.exec("SELECT COUNT(*) AS n FROM visitors WHERE first_seen >= ?", Date.parse(since)).one().n ?? 0),
      activeInPeriod: Number(sql.exec("SELECT COUNT(*) AS n FROM visitors WHERE last_seen >= ?", Date.parse(since)).one().n ?? 0),
    },
    byClient, byService, daily,
    feedback: { up: num(fb.up), down: num(fb.down), upConnected: num(fb.upc), downConnected: num(fb.downc), recent },
  };
}

const enc = new TextEncoder();
let keyPromise: Promise<CryptoKey> | null = null;
/** Keyed, irreversible pseudonym for an email or network, so counts are distinct without storing identities. */
export async function pseudonym(secret: string, value: string): Promise<string> {
  keyPromise ??= crypto.subtle.importKey("raw", enc.encode(`insights:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await keyPromise, enc.encode(value.trim().toLowerCase())));
  return [...sig.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
