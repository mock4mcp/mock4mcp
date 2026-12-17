/**
 * One Durable Object per (service, user email): that user's private, mutable sandbox.
 * Seeded from the service's fixtures on first use, re-seeded when fixtures change or after inactivity.
 */
import { DurableObject } from "cloudflare:workers";
import { SERVICES } from "../generated/registry";
import type { Env, MockUser } from "../types";
import { executeTool, seedCollections, type Rec, type Store, type ToolOutcome } from "./engine";

interface Meta {
  hash: string;
  lastAccess: number;
}

export class MockStore extends DurableObject<Env> {
  private cache = new Map<string, Rec[]>();

  private async ensureSeeded(serviceId: string, user: MockUser) {
    const svc = SERVICES[serviceId];
    const meta = await this.ctx.storage.get<Meta>("meta");
    const ttl = (svc.resetAfterHours ?? 72) * 3_600_000;
    const now = Date.now();
    if (!meta || meta.hash !== svc.dataHash || now - meta.lastAccess > ttl) {
      await this.seed(serviceId, user);
    } else if (now - meta.lastAccess > 60_000) {
      await this.ctx.storage.put("meta", { ...meta, lastAccess: now });
    }
  }

  private async seed(serviceId: string, user: MockUser) {
    const svc = SERVICES[serviceId];
    await this.ctx.storage.deleteAll();
    this.cache.clear();
    const cols = seedCollections(svc, user);
    const entries: Record<string, unknown> = { meta: { hash: svc.dataHash, lastAccess: Date.now() } satisfies Meta };
    for (const [name, recs] of Object.entries(cols)) {
      entries[`c:${name}`] = recs;
      this.cache.set(name, recs);
    }
    await this.ctx.storage.put(entries);
  }

  async callTool(serviceId: string, toolName: string, args: Record<string, unknown>, user: MockUser): Promise<ToolOutcome> {
    const svc = SERVICES[serviceId];
    const tool = svc?.tools.find((t) => t.name === toolName);
    if (!tool) return { isError: true, result: { error: "UNKNOWN_TOOL", message: `Unknown tool ${toolName}` } };
    await this.ensureSeeded(serviceId, user);
    const store: Store = {
      load: async (name) => {
        if (!(name in svc.data)) return undefined;
        let recs = this.cache.get(name);
        if (!recs) {
          recs = (await this.ctx.storage.get<Rec[]>(`c:${name}`)) ?? [];
          this.cache.set(name, recs);
        }
        return recs;
      },
      save: async (name, recs) => {
        this.cache.set(name, recs);
        await this.ctx.storage.put(`c:${name}`, recs);
      },
    };
    return executeTool(svc, tool, args, user, store);
  }

  async reset(serviceId: string, user: MockUser): Promise<void> {
    await this.seed(serviceId, user);
  }
}
