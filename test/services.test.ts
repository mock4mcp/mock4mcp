import { describe, expect, it } from "vitest";
import { SERVICES } from "../src/generated/registry";
import { executeTool, seedCollections, userFromEmail, type Store } from "../src/mcp/engine";

const user = userFromEmail("ada.lovelace@example.com");
function sandbox(id: string) {
  const svc = SERVICES[id];
  const cols = seedCollections(svc, user);
  const store: Store = { load: async (n) => cols[n], save: async (n, r) => void (cols[n] = r) };
  return async (name: string, args: Record<string, unknown> = {}) => {
    const tool = svc.tools.find((t) => t.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    return executeTool(svc, tool, args, user, store) as Promise<{ isError: boolean; result: any }>;
  };
}

describe("every service", () => {
  it("renders fixtures without leftover templates and every no-arg tool runs", async () => {
    for (const [id, svc] of Object.entries(SERVICES)) {
      const cols = seedCollections(svc, user);
      expect(JSON.stringify(cols), id).not.toMatch(/\{\{/);
      const call = sandbox(id);
      for (const t of svc.tools) {
        const req = ((t.inputSchema as any).required ?? []) as string[];
        if (req.length) continue;
        const r = await call(t.name);
        expect(r.isError, `${id}/${t.name}: ${JSON.stringify(r.result)}`).toBe(false);
      }
    }
  });
});

describe("github", () => {
  const A = { owner: "lumen-labs", repo: "atlas-api" };
  it("me, search, files vs directories", async () => {
    const call = sandbox("github");
    expect((await call("get_me")).result.login).toBe("ada-lovelace");
    expect((await call("search_repositories", { query: "org:lumen-labs" })).result.total_count).toBe(3);
    const root = await call("get_file_contents", { ...A, path: "" });
    expect(root.result.map((f: any) => f.path).sort()).toEqual(["README.md", "docs", "package.json", "src"]);
    const dir = await call("get_file_contents", { ...A, path: "src/middleware/" });
    expect(dir.result).toEqual([expect.objectContaining({ path: "src/middleware/ratelimit.ts", type: "file" })]);
    const file = await call("get_file_contents", { ...A, path: "README.md" });
    expect(file.result.content).toContain("# atlas-api");
    expect((await call("get_file_contents", { ...A, path: "nope.txt" })).isError).toBe(true);
  });
  it("issues: switch read/write, comments, search", async () => {
    const call = sandbox("github");
    expect((await call("issue_read", { method: "get", ...A, issue_number: 412 })).result.title).toMatch(/Rate limiter/);
    expect((await call("issue_read", { method: "get_comments", ...A, issue_number: 412 })).result).toHaveLength(4);
    const created = await call("issue_write", { method: "create", ...A, title: "New bug", labels: ["bug"] });
    expect(created.result.number).toBe(413);
    await call("issue_write", { method: "update", ...A, issue_number: 413, state: "closed" });
    expect((await call("issue_read", { method: "get", ...A, issue_number: 413 })).result.state).toBe("closed");
    expect((await call("issue_read", { method: "nope", ...A, issue_number: 1 })).isError).toBe(true);
    expect((await call("search_issues", { query: "is:open label:priority:high" })).result.total_count).toBe(2);
    expect((await call("list_issues", { ...A, state: "OPEN" })).result.totalCount).toBe(3);
  });
  it("pull requests", async () => {
    const call = sandbox("github");
    expect((await call("list_pull_requests", A)).result).toHaveLength(2);
    expect((await call("pull_request_read", { method: "get_files", ...A, pullNumber: 415 })).result).toHaveLength(3);
    const pr = await call("create_pull_request", { ...A, title: "x", head: "feat", base: "main" });
    await call("merge_pull_request", { ...A, pullNumber: pr.result.number });
    expect((await call("pull_request_read", { method: "get", ...A, pullNumber: pr.result.number })).result.merged).toBe(true);
  });
});

describe("slack", () => {
  it("history excludes replies; threads include parent; post + react", async () => {
    const call = sandbox("slack");
    const hist = await call("slack_get_channel_history", { channel_id: "C03INCIDENT" });
    expect(hist.result.messages).toHaveLength(1);
    const parent = hist.result.messages[0];
    const thread = await call("slack_get_thread_replies", { channel_id: "C03INCIDENT", thread_ts: parent.ts });
    expect(thread.result.messages).toHaveLength(4);
    await call("slack_reply_to_thread", { channel_id: "C03INCIDENT", thread_ts: parent.ts, text: "ack" });
    expect((await call("slack_get_thread_replies", { channel_id: "C03INCIDENT", thread_ts: parent.ts })).result.messages).toHaveLength(5);
    expect((await call("slack_get_channel_history", { channel_id: "C03INCIDENT" })).result.messages).toHaveLength(1);
    const posted = await call("slack_post_message", { channel_id: "C04RANDOM00", text: "hello" });
    expect(posted.result.ts).toMatch(/^\d+\.\d{6}$/);
    expect((await call("slack_add_reaction", { channel_id: "C04RANDOM00", timestamp: posted.result.ts, reaction: "wave" })).result.ok).toBe(true);
    expect((await call("slack_search_messages", { query: "rate limiter in:#incidents" })).result.messages.total).toBe(1);
    expect((await call("slack_get_user_profile", { user_id: `U${user.accountId}` })).result.profile.email).toBe(user.email);
  });
});

describe("linear", () => {
  it("me filter, get by identifier, create/update, comments", async () => {
    const call = sandbox("linear");
    const mine = await call("list_issues", { assignee: "me" });
    expect(mine.result.issues.length).toBe(4);
    expect((await call("get_issue", { id: "ENG-318" })).result.priorityLabel).toBe("Urgent");
    const c = await call("create_issue", { title: "Flaky test", team: "eng", priority: 2 });
    expect(c.result.identifier).toBe("ENG-319");
    await call("update_issue", { id: "ENG-319", state: "Done" });
    expect((await call("get_issue", { id: "ENG-319" })).result).toMatchObject({ status: "Done", priorityLabel: "High" });
    await call("create_comment", { issueId: "iss-ENG-318", body: "lgtm" });
    expect((await call("list_comments", { issueId: "ENG-318" })).result.comments).toHaveLength(3);
    expect((await call("get_team", { query: "ENG" })).result.name).toBe("Engineering");
  });
});

describe("notion", () => {
  it("search, fetch by url, create under database, append content", async () => {
    const call = sandbox("notion");
    const s = await call("notion-search", { query: "runbook" });
    expect(s.result.results[0].title).toBe("On-call runbook");
    expect((await call("notion-fetch", { id: s.result.results[0].url })).result.content).toContain("SEV2");
    const db = (await call("notion-search", { query: "Tasks" })).result.results.find((r: any) => r.type === "database");
    expect((await call("notion-query-data-sources", { data_source_id: db.id })).result.results).toHaveLength(5);
    const created = await call("notion-create-pages", { parent: { database_id: db.id }, pages: [{ properties: { Name: "New task", Status: "Not started" } }] });
    expect((await call("notion-query-data-sources", { data_source_id: db.id })).result.results).toHaveLength(6);
    const id = created.result.pages[0].id;
    await call("notion-update-page", { page_id: id, command: "append_content", content: "More" });
    expect((await call("notion-fetch", { id })).result.content).toContain("More");
  });
});

describe("calendar", () => {
  it("time-ranged listing, create, respond, freebusy, delete", async () => {
    const call = sandbox("calendar");
    const now = new Date();
    const week = { timeMin: now.toISOString(), timeMax: new Date(Date.now() + 7 * 864e5).toISOString() };
    const upcoming = await call("list-events", { calendarId: "primary", ...week });
    expect(upcoming.result.events.length).toBeGreaterThanOrEqual(5);
    expect(upcoming.result.events.every((e: any) => e.start.dateTime < week.timeMax)).toBe(true);
    const review = (await call("search-events", { query: "design review" })).result.events[0];
    const r = await call("respond-to-event", { eventId: review.id, response: "accepted" });
    expect(r.result.responseStatus).toBe("accepted");
    expect((await call("get-event", { eventId: review.id })).result.attendees.find((a: any) => a.self).responseStatus).toBe("accepted");
    const ev = await call("create-event", { summary: "Pairing", start: { dateTime: week.timeMin }, end: { dateTime: week.timeMax }, attendees: [{ email: "x@example.com" }] });
    expect(ev.result.attendees).toHaveLength(2);
    const fb = await call("get-freebusy", week);
    expect(fb.result.calendars.primary.busy.length).toBeGreaterThan(0);
    await call("delete-event", { eventId: ev.result.id });
    expect((await call("search-events", { query: "Pairing" })).result.events).toHaveLength(0);
  });
});
