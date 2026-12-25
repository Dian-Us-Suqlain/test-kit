#!/usr/bin/env node
// Opens every page of a website at phone and desktop width and reports what is broken.
//   node smoke.mjs --url http://localhost:3000 [--start "npm start"] [--from /,/help] [--state login.json]
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import path from "node:path";

const { values: o } = parseArgs({ options: {
  url: { type: "string" }, start: { type: "string" }, from: { type: "string", default: "/" }, state: { type: "string" },
  max: { type: "string", default: "60" }, "per-folder": { type: "string", default: "4" }, ignore: { type: "string" },
  skip: { type: "string" }, shots: { type: "string" }, widths: { type: "string", default: "390,1280" }, wait: { type: "string", default: "120" }, jobs: { type: "string", default: "3" },
} });
if (!o.url) { console.error("--url is needed"); process.exit(2); }
const base = new URL(o.url), ignore = o.ignore && new RegExp(o.ignore), skip = o.skip && new RegExp(o.skip);

// The project's own Playwright comes first; one without its browser installed is passed over
async function launch() {
  let why = "Playwright isn't installed here or in the test kit: npm i in test-kit/smoke";
  for (const from of [process.cwd(), import.meta.dirname]) for (const name of ["playwright", "@playwright/test", "playwright-core"]) {
    let kit; try { kit = createRequire(path.join(from, "x.js"))(name); } catch (e) { if (e.code === "MODULE_NOT_FOUND") continue; throw e; }
    try { return await kit.chromium.launch(); } catch (e) { if (!/Executable doesn't exist/.test(e.message)) throw e; why = "Playwright's browser isn't installed: npx playwright install chromium in test-kit/smoke"; }
  }
  stop(); console.error(why); process.exit(77);
}
const answers = async (url) => { try { return (await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) })).status; } catch { return 0; } };

let server, said = "";
const stop = () => { if (server) try { process.kill(-server.pid, "SIGTERM"); } catch { /* already gone */ } server = undefined; };
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { stop(); process.exit(130); });
process.on("exit", stop);

if (o.start) {
  if (await answers(base)) { console.error(`Something already answers at ${base.origin}. Stop it first, or the wrong site gets tested.`); process.exit(2); }
  server = spawn("bash", ["-c", o.start], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [server.stdout, server.stderr]) s.on("data", (d) => { said = (said + d).slice(-4000); });
  let ended = false; server.on("exit", () => { ended = true; });
  for (let i = 0; !(await answers(base)); i++) {
    if (ended || i >= Number(o.wait)) { console.error(`The site didn't start: ${o.start}\n${said}`); stop(); process.exit(1); }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const browser = await launch();
const widths = o.widths.split(",").map(Number), queue = [], known = new Set(), folders = new Map(), unvisited = [], problems = [];
let visited = 0;
function add(href, from) {
  let u; try { u = new URL(href, base); } catch { return; }
  if (u.origin !== base.origin || !/^https?:$/.test(u.protocol)) return;
  const key = u.pathname;
  if (known.has(key) || skip?.test(key)) return;
  known.add(key);
  // Hundreds of product pages are one page with other words: open a few, and only ask whether the rest answer
  const folder = path.posix.dirname(key), n = folders.get(folder) ?? 0;
  const file = /\.[a-z0-9]{2,5}$/i.test(key) && !/\.html?$/i.test(key);
  if (file || (folder !== "/" && n >= Number(o["per-folder"])) || known.size - unvisited.length > Number(o.max)) { unvisited.push([key, from]); return; }
  folders.set(folder, n + 1); queue.push([key, from]);
}
// Vercel's visitor counter exists only on Vercel
const elsewhere = /\/_vercel\/(insights|speed-insights)\//;
const report = (page, width, what) => { if (!ignore?.test(what) && !elsewhere.test(what)) problems.push({ page, where: `${page}${width ? ` (${width} wide)` : ""}`, what }); };

async function open(key, from) {
  for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 600, hasTouch: width < 600, storageState: o.state, reducedMotion: "reduce" });
    const page = await context.newPage(), seen = new Set();
    const say = (w) => { if (!seen.has(w)) { seen.add(w); report(key, width, w); } };
    page.on("pageerror", (e) => say(`script error: ${e.message.split("\n")[0]}`));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) say(`console error: ${m.text().split("\n")[0].slice(0, 200)}`); });
    page.on("response", (r) => { const u = new URL(r.url()); if (r.status() >= 400 && u.origin === base.origin && r.request().resourceType() !== "document") say(`${r.status()} for ${u.pathname}`); });
    try {
      const answer = await page.goto(new URL(key, base).href, { waitUntil: "load", timeout: 30000 });
      if (answer && answer.status() >= 400) say(`answers ${answer.status()}${from ? `, linked from ${from}` : ""}`);
      await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      const found = await page.evaluate(() => {
        const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        let who = "";
        if (wide > 1) for (const e of document.querySelectorAll("body *")) { const r = e.getBoundingClientRect(); if (r.width && r.right > document.documentElement.clientWidth + 1) { who = e.tagName.toLowerCase() + (e.id ? `#${e.id}` : typeof e.className === "string" && e.className ? `.${e.className.trim().split(/\s+/)[0]}` : ""); break; } }
        return { wide, who, text: document.body.innerText.trim().length, title: document.title.trim(),
          links: [...document.querySelectorAll("a[href]")].map((a) => a.href),
          broken: [...document.images].filter((i) => i.complete && !i.naturalWidth && i.currentSrc).map((i) => i.currentSrc.slice(0, 120)) };
      });
      if (found.wide > 1) say(`scrolls sideways by ${found.wide} px${found.who ? `, because of ${found.who}` : ""}`);
      if (!found.text) say("the page is empty");
      if (!found.title) say("no title");
      for (const b of found.broken) say(`picture doesn't load: ${b}`);
      for (const l of found.links) add(l, key);
      if (o.shots) await page.screenshot({ path: path.join(o.shots, `${key.replace(/[^\w-]+/g, "_").replace(/^_|_$/g, "") || "home"}-${width}.png`), fullPage: true });
    } catch (e) { say(`didn't open: ${e.message.split("\n")[0]}`); }
    await context.close();
  }
  visited++;
}

for (const f of o.from.split(",")) add(f.trim(), "");
const busy = new Set();
while (queue.length || busy.size) {
  while (queue.length && busy.size < Number(o.jobs)) { const p = open(...queue.shift()).finally(() => busy.delete(p)); busy.add(p); }
  await Promise.race(busy);
}
await browser.close();
const ask = unvisited.slice(0, 300);
for (let i = 0; i < ask.length; i += 8) await Promise.all(ask.slice(i, i + 8).map(async ([key, from]) => { const s = await answers(new URL(key, base)); if (!s || s >= 400) report(key, 0, `answers ${s || "nothing"}, linked from ${from}`); }));
stop();
// The same fault on every page is one fault: named once, with the first page and how many more. A page that is itself dead or empty is always named.
const kinds = Map.groupBy(problems, (p) => (/^(answers|didn't open|the page is empty|no title)/.test(p.what) ? `${p.page} ` : "") + p.what);
for (const on of kinds.values()) { const what = on[0].what, more = new Set(on.map((p) => p.page)).size - 1; console.log(`error  ${on[0].where}: ${what}${more ? ` (and on ${more} more page${more === 1 ? "" : "s"})` : on.length > 1 && on.length === widths.length ? " (at every width)" : ""}`); }
console.log(`${visited} pages opened at ${widths.join(" and ")} wide, ${ask.length} more only asked for${unvisited.length > ask.length ? `, ${unvisited.length - ask.length} not looked at` : ""}: ${kinds.size || "no"} problem${kinds.size === 1 ? "" : "s"}`);
process.exit(kinds.size ? 1 : 0);
