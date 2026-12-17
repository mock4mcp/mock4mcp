#!/usr/bin/env node
/**
 * Renders the PNG brand assets from brand/logo.svg with headless Chrome:
 *   public/apple-touch-icon.png (180×180) and public/og-image.png (1200×630, link previews).
 * Run after changing the logo:  CHROME="/path/to/chrome" node scripts/render-brand.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const logo = readFileSync(join(root, "brand", "logo.svg"), "utf8");
const services = ["GitHub", "Gmail", "Google Calendar", "HubSpot", "Linear", "Notion", "Slack"];
const tmp = mkdtempSync(join(tmpdir(), "m4m-brand-"));

function render(name, width, height, html) {
  const file = join(tmp, `${name}.html`);
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden}</style>${html}`);
  execFileSync(chrome, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${join(tmp, "profile")}`,
    `--window-size=${width},${height}`, "--virtual-time-budget=4000",
    `--screenshot=${join(root, "public", `${name}.png`)}`, `file://${file}`,
  ], { stdio: "ignore" });
  console.log(`public/${name}.png`);
}

// iOS rounds the corners itself, so the touch icon is a full-bleed square.
render("apple-touch-icon", 180, 180, `<div style="width:180px;height:180px;background:#1b1f3b;display:grid;place-items:center">
  <div style="width:192px;height:192px">${logo.replace("<svg ", '<svg width="192" height="192" ')}</div></div>`);

render("og-image", 1200, 630, `
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600&family=JetBrains+Mono:wght@800&family=Fredoka:wght@700&display=swap">
<div style="width:1200px;height:630px;box-sizing:border-box;padding:70px 70px;display:flex;align-items:center;gap:60px;
  background:radial-gradient(circle at 22% 50%,#6d4ff2 0,#3a2c9e 24%,#1b1f3b 52%,#12142a 100%);color:#fff;font-family:Inter,system-ui,sans-serif">
  <div style="flex:none;transform:rotate(-6deg);filter:drop-shadow(0 24px 40px rgba(0,0,0,.45))">${logo.replace("<svg ", '<svg width="330" height="330" ')}</div>
  <div style="display:grid;gap:18px">
    <div style="font:800 84px/1 'JetBrains Mono',monospace;letter-spacing:-.04em">mock<span style="color:#a78bfa">4</span>mcp</div>
    <div style="font:600 34px/1.25 Inter,sans-serif;color:#e7e5ff">Mock MCP servers for testing AI&nbsp;agents</div>
    <div style="font:500 20px/1.4 Inter,sans-serif;color:#b9b6d8;white-space:nowrap">${services.join(" · ")}</div>
    <div style="margin-top:6px;display:flex;gap:12px;align-items:center">
      <span style="font:700 24px Fredoka,sans-serif;background:#f59e0b;color:#1b1f3b;padding:8px 18px;border-radius:999px">Mock it till you make it.</span>
      <span style="font:600 20px Inter,sans-serif;color:#b9b6d8">www.mock4mcp.dev</span>
    </div>
  </div>
</div>`);
