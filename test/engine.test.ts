import { describe, expect, it } from "vitest";
import { SERVICES } from "../src/generated/registry";
import { executeTool, parseQuery, seedCollections, userFromEmail, type Rec, type Store } from "../src/mcp/engine";
import { render } from "../src/mcp/template";

const user = userFromEmail("ada.lovelace@example.com");

function sandbox(serviceId: string) {
  const svc = SERVICES[serviceId];
  const cols = seedCollections(svc, user);
  const store: Store = { load: async (n) => cols[n], save: async (n, r) => void (cols[n] = r) };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const tool = svc.tools.find((t) => t.name === name)!;
    expect(tool, name).toBeTruthy();
    return executeTool(svc, tool, args, user, store) as Promise<{ isError: boolean; result: any }>;
  };
  return { call, cols };
}

describe("template", () => {
  it("renders raw values, interpolation, coalesce, $map and $if", () => {
    const ctx = { args: { a: [1, 2], name: "x" }, user };
    expect(render("{{args.a}}", ctx)).toEqual([1, 2]);
    expect(render("hi {{args.name}} {{args.missing ?? 'dflt'}}", ctx)).toBe("hi x dflt");
    expect(render({ $map: "args.a", as: "n", to: { v: "{{n}}" } }, ctx)).toEqual([{ v: 1 }, { v: 2 }]);
    expect(render({ k: { $if: "args.nope", then: 1 } }, ctx)).toEqual({});
    expect(render("{{merge(obj('a', 1), obj('b', 2))}}", ctx)).toEqual({ a: 1, b: 2 });
  });
  it("personalises fixtures", () => {
    expect(user.name).toBe("Ada Lovelace");
    const cols = seedCollections(SERVICES.gmail, user);
    expect(JSON.stringify(cols.messages)).not.toContain("{{");
    expect(cols.messages[0].to).toContain("ada.lovelace@example.com");
  });
});

describe("hubspot", () => {
  it("lists with pagination and projection", async () => {
    const { call } = sandbox("hubspot");
    const r = await call("hubspot-list-objects", { objectType: "contacts", limit: 5, properties: ["email"] });
    expect(r.isError).toBe(false);
    expect(r.result.results).toHaveLength(5);
    expect(Object.keys(r.result.results[0].properties)).toEqual(["email"]);
    expect(r.result.paging.next.after).toBe("5");
    const p2 = await call("hubspot-list-objects", { objectType: "contacts", limit: 5, after: "5" });
    expect(p2.result.results[0].id).not.toBe(r.result.results[0].id);
  });
  it("searches with query, filterGroups and sorts", async () => {
    const { call } = sandbox("hubspot");
    const q = await call("hubspot-search-objects", { objectType: "contacts", query: "lumenharbor" });
    expect(q.result.total).toBe(2);
    const f = await call("hubspot-search-objects", {
      objectType: "deals",
      filterGroups: [{ filters: [{ propertyName: "amount", operator: "GTE", value: "100000" }] }],
      sorts: [{ propertyName: "amount", direction: "DESCENDING" }],
    });
    expect(f.result.results.map((d: Rec) => (d.properties as Rec).amount)).toEqual(["320000", "185000", "142000"]);
  });
  it("creates, reads back and updates", async () => {
    const { call } = sandbox("hubspot");
    const c = await call("hubspot-batch-create-objects", {
      objectType: "contacts", inputs: [{ properties: { email: "new@example.com", firstname: "New" } }],
    });
    const id = c.result.results[0].id;
    expect(c.result.results[0].properties.hubspot_owner_id).toBe(String(user.accountId));
    const u = await call("hubspot-batch-update-objects", { objectType: "contacts", inputs: [{ id, properties: { jobtitle: "CEO" } }] });
    expect(u.result.results[0].properties).toMatchObject({ email: "new@example.com", jobtitle: "CEO" });
    const r = await call("hubspot-batch-read-objects", { objectType: "contacts", inputs: [{ id }, { id: "nope" }] });
    expect(r.result.results).toHaveLength(1);
    expect(r.result.numErrors).toBe(1);
  });
  it("traverses associations", async () => {
    const { call } = sandbox("hubspot");
    const a = await call("hubspot-list-associations", { objectType: "deals", objectId: "9300201", toObjectType: "contacts" });
    expect(a.result.results).toEqual([{ toObjectId: 5100101, associationTypes: [{ category: "HUBSPOT_DEFINED", typeId: 3, label: null }] }]);
  });
  it("validates arguments", async () => {
    const { call } = sandbox("hubspot");
    const r = await call("hubspot-list-objects", { objectType: "widgets" });
    expect(r.isError).toBe(true);
    expect(r.result.details[0]).toMatch(/must be one of/);
  });
  it("static user details", async () => {
    const { call } = sandbox("hubspot");
    expect((await call("hubspot-get-user-details")).result.user).toBe("ada.lovelace@example.com");
  });
});

describe("gmail", () => {
  it("parses queries", () => {
    expect(parseQuery('from:priya -label:spam "price lock" is:unread')).toEqual([
      { neg: false, key: "from", value: "priya" },
      { neg: true, key: "label", value: "spam" },
      { neg: false, key: undefined, value: "price lock" },
      { neg: false, key: "is", value: "unread" },
    ]);
  });
  it("searches with gmail syntax", async () => {
    const { call } = sandbox("gmail");
    const unread = await call("search_emails", { query: "is:unread" });
    expect(unread.result.messages).toHaveLength(3);
    expect((await call("search_emails", { query: "from:priya has:attachment" })).result.messages).toHaveLength(1);
    expect((await call("search_emails", { query: "label:clients newer_than:2d" })).result.resultSizeEstimate).toBe(4);
    const all = await call("search_emails", {});
    expect(all.result.resultSizeEstimate).toBe(14); // spam + trash excluded
    expect((await call("search_emails", { query: "in:trash" })).result.messages).toHaveLength(1);
    expect(all.result.messages[0].date >= all.result.messages[1].date).toBe(true);
  });
  it("threads, send, modify, trash", async () => {
    const { call } = sandbox("gmail");
    const first = (await call("search_emails", { query: "subject:renewal" })).result.messages[0];
    const thread = await call("get_thread", { threadId: first.threadId });
    expect(thread.result.messages).toHaveLength(3);
    const sent = await call("send_email", { to: ["priya.raman@brightpathlogistics.example"], subject: "Re: Renewal", body: "See you Thursday", threadId: first.threadId });
    expect(sent.result.labelIds).toEqual(["SENT"]);
    expect((await call("get_thread", { threadId: first.threadId })).result.messages).toHaveLength(4);
    const m = await call("modify_email", { messageId: first.id, removeLabelIds: ["UNREAD"], addLabelIds: ["STARRED"] });
    expect(m.result.labelIds).toContain("STARRED");
    expect(m.result.labelIds).not.toContain("UNREAD");
    await call("delete_email", { messageId: first.id });
    expect((await call("search_emails", { query: "subject:renewal" })).result.messages.map((x: Rec) => x.id)).not.toContain(first.id);
    const bad = await call("read_email", { messageId: "doesnotexist" });
    expect(bad.isError).toBe(true);
    const bad2 = await call("send_email", { to: ["not-an-email"], subject: "x", body: "y" });
    expect(bad2.isError).toBe(true);
  });
  it("drafts and labels", async () => {
    const { call } = sandbox("gmail");
    const d = await call("draft_email", { to: ["x@example.com"], subject: "Hi", body: "Draft body" });
    expect(d.result.id).toMatch(/^r\d{19}$/);
    expect((await call("list_drafts")).result.drafts).toHaveLength(2);
    expect((await call("delete_draft", { draftId: d.result.id })).result.deleted).toBe(true);
    const l = await call("create_label", { name: "Follow up" });
    expect(l.result.id).toMatch(/^Label_\d+$/);
    expect((await call("list_email_labels")).result.labels.some((x: Rec) => x.name === "Follow up")).toBe(true);
  });
});
