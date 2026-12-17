#!/usr/bin/env node
/**
 * Compiles services/<id>/{service.json, tools.json, data/*.json} into src/generated/registry.ts
 * and validates them, so adding a mock server never requires touching TypeScript.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const servicesDir = join(root, "services");
const outFile = join(root, "src", "generated", "registry.ts");

const RESERVED = new Set(["www", "oauth", "api", "mcp", "docs", "static", "assets", "mail", "admin"]);
const HANDLER_TYPES = new Set(["static", "list", "get", "create", "update", "delete", "switch"]);
const errors = [];
const fail = (where, msg) => errors.push(`${where}: ${msg}`);

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(path.replace(root + "/", ""), `cannot parse JSON (${e.message})`);
    return undefined;
  }
}

const si = await import("simple-icons").catch(() => null);
function simpleIcon(slug) {
  if (!si) return null;
  return Object.values(si).find((i) => i && i.slug === slug) ?? null;
}

/** Write only when content changed, so `wrangler dev`'s watcher doesn't rebuild in a loop. */
function writeIfChanged(file, content) {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return;
  writeFileSync(file, content);
}

const services = {};
for (const id of readdirSync(servicesDir).sort()) {
  const dir = join(servicesDir, id);
  if (!statSync(dir).isDirectory() || id.startsWith("_") || id.startsWith(".")) continue;
  const where = `services/${id}`;
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(id)) fail(where, "folder name must be a lowercase DNS label (it becomes the subdomain)");
  if (RESERVED.has(id)) fail(where, `"${id}" is a reserved subdomain`);

  const svc = readJson(join(dir, "service.json"));
  if (!svc) continue;
  if (svc.id && svc.id !== id) fail(where, `service.json id "${svc.id}" must match folder name`);
  for (const k of ["name", "description"]) if (typeof svc[k] !== "string") fail(where, `service.json needs "${k}"`);

  const toolsFile = join(dir, "tools.json");
  let tools = existsSync(toolsFile) ? readJson(toolsFile) : [];
  const toolsDir = join(dir, "tools");
  if (existsSync(toolsDir)) {
    for (const f of readdirSync(toolsDir).filter((f) => f.endsWith(".json")).sort()) tools = tools.concat(readJson(join(toolsDir, f)) ?? []);
  }

  const data = {};
  const dataDir = join(dir, "data");
  if (existsSync(dataDir)) {
    for (const f of readdirSync(dataDir).filter((f) => f.endsWith(".json")).sort()) {
      const recs = readJson(join(dataDir, f));
      if (!Array.isArray(recs)) fail(`${where}/data/${f}`, "must be a JSON array of records");
      else data[f.replace(/\.json$/, "")] = recs;
    }
  }

  const names = new Set();
  for (const [i, t] of (tools ?? []).entries()) {
    const tw = `${where}/tools[${i}${t?.name ? ` ${t.name}` : ""}]`;
    if (!t || typeof t.name !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(t.name)) fail(tw, "invalid or missing name");
    if (names.has(t.name)) fail(tw, "duplicate tool name");
    names.add(t.name);
    if (typeof t.description !== "string") fail(tw, "missing description");
    if (!t.inputSchema || t.inputSchema.type !== "object") fail(tw, 'inputSchema must be a JSON Schema with type "object"');
    const checkHandler = (h, hw) => {
      if (!h || !HANDLER_TYPES.has(h.type)) return fail(hw, `handler.type must be one of ${[...HANDLER_TYPES].join(", ")}`);
      if (h.type === "switch") {
        if (typeof h.on !== "string" || !h.cases || typeof h.cases !== "object") return fail(hw, 'switch handler needs "on" and "cases"');
        for (const [k, sub] of Object.entries(h.cases)) checkHandler(sub, `${hw}.cases.${k}`);
        if (h.default) checkHandler(h.default, `${hw}.default`);
      } else if (h.type !== "static") {
        if (typeof h.collection !== "string") fail(hw, "handler.collection is required");
        else if (!h.collection.includes("{{") && !(h.collection in data)) fail(hw, `collection "${h.collection}" has no data/${h.collection}.json`);
      }
    };
    checkHandler(t.handler, `${tw}.handler`);
  }

  // "logo": "simple-icons:<slug>" is resolved to an inline SVG path at build time.
  if (typeof svc.logo === "string" && svc.logo.startsWith("simple-icons:")) {
    const icon = simpleIcon(svc.logo.slice("simple-icons:".length));
    if (!icon) fail(where, `unknown simple-icons slug in "${svc.logo}"`);
    else svc.logoSvg = { path: icon.path, hex: `#${icon.hex}` };
  }
  const dataHash = createHash("sha256").update(JSON.stringify({ data, v: svc.version ?? "" })).digest("hex").slice(0, 16);
  services[id] = { ...svc, id, tools, data, dataHash };
}

// Every service needs a route in wrangler.jsonc to be reachable in production.
const wrangler = readFileSync(join(root, "wrangler.jsonc"), "utf8");
for (const id of Object.keys(services)) {
  if (!wrangler.includes(`"${id}.`)) console.warn(`warning: wrangler.jsonc has no route for ${id}.<domain> — add { "pattern": "${id}.mock4mcp.dev", "custom_domain": true }`);
}

if (errors.length) {
  console.error(`Service config errors:\n  - ${errors.join("\n  - ")}`);
  process.exit(1);
}

mkdirSync(dirname(outFile), { recursive: true });
// Client logos for the "Add to…" buttons (falls back to text when a brand isn't in simple-icons).
const clientIcons = Object.fromEntries(["claude", "cursor", "github"].map((s) => [s, simpleIcon(s)]).filter(([, i]) => i).map(([s, i]) => [s, { path: i.path, hex: `#${i.hex}` }]));
// Brand: brand/logo.svg is the single source. Copy it to public/ (logo + favicon) and expose its
// inner markup so pages can inline it as a <symbol>.
const logoSrc = readFileSync(join(root, "brand", "logo.svg"), "utf8");
mkdirSync(join(root, "public"), { recursive: true });
writeIfChanged(join(root, "public", "logo.svg"), logoSrc);
writeIfChanged(join(root, "public", "favicon.svg"), logoSrc);
const logoInner = logoSrc.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>[\s\S]*$/, "").replace(/\s+/g, " ").trim();
writeIfChanged(
  join(dirname(outFile), "logo.ts"),
  `// GENERATED from brand/logo.svg by scripts/build-registry.mjs — do not edit.\nexport const LOGO_INNER = ${JSON.stringify(logoInner)};\n`,
);

// Agent Skills: skills/<name>/SKILL.md is the single source for the Claude Code plugin and the
// website's /.well-known/agent-skills index.
const skillsDir = join(root, "skills");
const skills = existsSync(skillsDir)
  ? readdirSync(skillsDir).filter((d) => existsSync(join(skillsDir, d, "SKILL.md"))).sort().map((dir) => {
      const content = readFileSync(join(skillsDir, dir, "SKILL.md"), "utf8");
      const fm = /^---\n([\s\S]*?)\n---/.exec(content)?.[1] ?? "";
      const field = (k) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(fm)?.[1]?.trim();
      const name = field("name") ?? dir;
      const description = field("description");
      if (name !== dir) errors.push(`skills/${dir}: frontmatter name "${name}" must match the folder name`);
      if (!description) errors.push(`skills/${dir}: frontmatter needs a description`);
      return { name, description, content };
    })
  : [];
writeIfChanged(
  join(dirname(outFile), "skills.ts"),
  `// GENERATED from skills/*/SKILL.md by scripts/build-registry.mjs — do not edit.\nexport const SKILLS: { name: string; description: string; content: string }[] = ${JSON.stringify(skills, null, 1)};\n`,
);
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }

// UI icons from lucide-static (ISC): keep only the inner shapes; the site wraps them in its own <svg>.
const UI_ICON_NAMES = { connect: "plug-zap", inspect: "scan-search", extend: "puzzle" };
const uiIcons = {};
for (const [key, file] of Object.entries(UI_ICON_NAMES)) {
  const svgPath = join(root, "node_modules", "lucide-static", "icons", `${file}.svg`);
  if (!existsSync(svgPath)) { console.warn(`warning: lucide icon ${file} not found; run npm install`); continue; }
  uiIcons[key] = readFileSync(svgPath, "utf8").replace(/<!--.*?-->/gs, "").replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>[\s\S]*$/, "").replace(/\s+/g, " ").trim();
}
writeIfChanged(
  join(dirname(outFile), "icons.ts"),
  `// GENERATED by scripts/build-registry.mjs — do not edit.\n` +
    `export const CLIENT_ICONS: Record<string, { path: string; hex: string }> = ${JSON.stringify(clientIcons)};\n` +
    `/** Inner SVG markup of Lucide icons (ISC license), drawn on a 24×24 stroke grid. */\n` +
    `export const UI_ICONS: Record<string, string> = ${JSON.stringify(uiIcons, null, 1)};\n`,
);
writeIfChanged(
  outFile,
  `// GENERATED by scripts/build-registry.mjs from services/ — do not edit.\nimport type { RegisteredService } from "../types";\n\nexport const SERVICES: Record<string, RegisteredService> = ${JSON.stringify(services, null, 1)} as unknown as Record<string, RegisteredService>;\n`,
);
const summary = Object.values(services).map((s) => `${s.id} (${s.tools.length} tools, ${Object.keys(s.data).length} collections)`);
console.log(`registry: ${summary.join(", ")}`);
