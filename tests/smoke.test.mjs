// The smoke test against a small site with one fault of each kind: node --test tests/smoke.test.mjs
import { describe, it } from "node:test"; import assert from "node:assert/strict"; import { createServer } from "node:http"; import { spawn } from "node:child_process"; import path from "node:path"; import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os";
const cases = [], test = (name, run) => cases.push([name, run]); // run three at a time, at the end of this file
const kit = path.join(import.meta.dirname, ".."), page = (body, title = "T") => `<!doctype html><meta name=viewport content="width=device-width"><title>${title}</title><link rel=icon href="data:,">${body}`;
const good = { "/": page('<a href="/about">About</a>'), "/about": page('<a href="/">Home</a>') };
const bad = { "/": page('<a href="/wide">w</a><a href="/script">s</a><a href="/gone">g</a><a href="/pic">p</a><a href="/empty">e</a>' + [1, 2, 3, 4, 5, 6].map((n) => `<a href="/items/${n}">${n}</a>`).join("")),
  "/wide": page('<div class="table" style="width:700px">wide</div>'), "/script": page("hi<script>nope()</script>"), "/pic": page('pic<img src="/none.png">'), "/empty": page(""), ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`/items/${n}`, page("item")])) };
async function smoke(pages, ...more) {
  const server = createServer((q, r) => { const p = pages[q.url]; if (typeof p === "function") return p(q, r); r.writeHead(p ? 200 : 404, { "content-type": "text/html" }).end(p ?? page("none")); }); await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`, c = spawn("node", [path.join(kit, "smoke/smoke.mjs"), "--url", url, ...more]); let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
  const code = await new Promise((r) => c.on("exit", r)); server.close(); server.closeAllConnections(); return { code, out };
}
test("a site without faults passes", async () => { const { code, out } = await smoke(good); assert.equal(code, 0, out); assert.match(out, /2 pages opened.*no problems/); });
test("each kind of fault is named with its page", async () => {
  const { code, out } = await smoke(bad); assert.equal(code, 1);
  for (const r of [/\/wide \(390 wide\): scrolls sideways by \d+ px, because of div\.table/, /\/script .*script error: nope is not defined/, /\/gone .*answers 404, linked from \//, /\/pic .*picture doesn't load/, /\/empty .*the page is empty/, /\/items\/6: answers 404, linked from \//]) assert.match(out, r);
  assert.doesNotMatch(out, /\/wide \(1280 wide\)/); assert.match(out, /2 more only asked for/);
});
test("a fault on every page is one line, and Vercel's own counter is none", async () => {
  const both = (link) => page(`<a href="${link}">x</a><script>nope()</script><script src="/_vercel/insights/script.js"></script>`), { out } = await smoke({ "/": both("/b"), "/b": both("/") });
  assert.match(out, /nope is not defined \(and on 1 more page\)/); assert.match(out, /: 1 problem\n/); assert.doesNotMatch(out, /_vercel/);
});
test("known faults can be left out", async () => { assert.equal((await smoke({ "/": page("<script>nope()</script>hi") }, "--ignore", "nope is not")).code, 0); });
test("it won't test a site that was already running", async () => { const { code, out } = await smoke(good, "--start", "sleep 5"); assert.equal(code, 2); assert.match(out, /already answers/); });
test("a site that doesn't start says why", async () => { const c = spawn("node", [path.join(kit, "smoke/smoke.mjs"), "--url", "http://localhost:59321", "--start", "echo no settings; exit 1"]); let out = ""; c.stderr.on("data", (d) => (out += d)); assert.equal(await new Promise((r) => c.on("exit", r)), 1); assert.match(out, /no settings/); });
const send = (code, headers = {}, body = "") => (q, r) => r.writeHead(code, headers).end(body), to = (location) => send(302, { location });
test("links with a query, in a drawing, to a download, and lazy pictures", async () => {
  const { code, out } = await smoke({ "/": page('<a href="/item?id=5">i</a><svg width=9 height=9><a href="/ok"><text>x</text></a></svg><a href="/export">e</a><div style="height:9000px"></div><img loading=lazy src="/late.png">'),
    "/item": send(400), "/item?id=5": page("item"), "/ok": page("ok"), "/export": send(200, { "content-type": "text/csv", "content-disposition": "attachment; filename=a.csv" }, "a,b") });
  assert.equal(code, 1); assert.match(out, /picture doesn't load: \S+late\.png/); assert.match(out, /4 pages opened/); assert.doesNotMatch(out, /item|object|export/);
});
test("an API elsewhere that fails is named", async () => {
  const api = createServer(send(500, { "access-control-allow-origin": "*" })); await new Promise((r) => api.listen(0, r)); const at = `http://localhost:${api.address().port}`;
  const { code, out } = await smoke({ "/": page(`hi<script>fetch("${at}/cart").catch(() => {}); fetch("http://localhost:9/off").catch(() => {})</script>`) }); api.close(); api.closeAllConnections();
  assert.equal(code, 1); assert.match(out, new RegExp(`500 for ${at}/cart`)); assert.match(out, /no answer from http:\/\/localhost:9\/off/);
});
test("where a page leads counts", async () => {
  const other = createServer(send(200, { "content-type": "text/html" }, page("<script>theirs()</script>"))); await new Promise((r) => other.listen(0, r)); const at = `http://localhost:${other.address().port}/`;
  let { code, out } = await smoke({ "/": page('<a href="/out">o</a>'), "/out": to(at) }); assert.equal(code, 0, out);
  ({ code, out } = await smoke({ "/": to(at) })); assert.equal(code, 1); assert.match(out, /leads to http:\/\/localhost:\d+, so nothing here was tested/); other.close(); other.closeAllConnections();
  const locked = { "/": to("/login"), "/login": page("Sign in") }; ({ code, out } = await smoke(locked)); assert.equal(code, 0, out); assert.match(out, /1 page leads to \/login/);
  const file = path.join(mkdtempSync(path.join(tmpdir(), "smoke-")), "s.json"); writeFileSync(file, '{"cookies":[],"origins":[]}'); ({ code, out } = await smoke(locked, "--state", file)); assert.equal(code, 1); assert.match(out, /saved sign-in no longer works/);
});
test("files are asked for with the saved sign-in", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "smoke-")), "s.json"); writeFileSync(file, JSON.stringify({ cookies: [{ name: "s", value: "1", domain: "localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] }));
  const site = { "/": page('<a href="/private.pdf">p</a>'), "/private.pdf": (q, r) => r.writeHead(/s=1/.test(q.headers.cookie) ? 200 : 403).end() };
  assert.equal((await smoke(site, "--state", file)).code, 0); assert.equal((await smoke(site)).code, 1);
});
test("a start page that can't be opened is an error, and a site can live under a path", async () => {
  const { code, out } = await smoke(good, "--from", "http://127.0.0.1:1/"); assert.equal(code, 2); assert.match(out, /isn't on http/);
  const site = createServer((q, r) => { const p = { "/app/": page('<a href="b">b</a><a href="/other">o</a>'), "/app/b": page("b"), "/other": page("<script>nope()</script>") }[q.url]; r.writeHead(p ? 200 : 404, { "content-type": "text/html" }).end(p); }); await new Promise((r) => site.listen(0, r));
  const c = spawn("node", [path.join(kit, "smoke/smoke.mjs"), "--url", `http://localhost:${site.address().port}/app/`]); let said = ""; c.stdout.on("data", (d) => (said += d)); assert.equal(await new Promise((r) => c.on("exit", r)), 0, said); assert.match(said, /2 pages opened.*1 more only asked for/); site.close(); site.closeAllConnections();
});
test("a server that won't stop is gone before the smoke test ends", async () => {
  const c = spawn("node", [path.join(kit, "smoke/smoke.mjs"), "--url", "http://localhost:59322", "--start", `node -e 'process.on("SIGTERM", () => {}); require("http").createServer((q, r) => r.setHeader("content-type", "text/html").end("<title>T</title>hi")).listen(59322)'`]); let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
  assert.equal(await new Promise((r) => c.on("exit", r)), 0, out); await assert.rejects(fetch("http://localhost:59322"));
});
describe("smoke", { concurrency: 3 }, () => { for (const [name, run] of cases) it(name, run); });
