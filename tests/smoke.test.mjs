// The smoke test against a small site with one fault of each kind: node --test tests/smoke.test.mjs
import { test } from "node:test"; import assert from "node:assert/strict"; import { createServer } from "node:http"; import { spawn } from "node:child_process"; import path from "node:path";
const kit = path.join(import.meta.dirname, ".."), page = (body, title = "T") => `<!doctype html><meta name=viewport content="width=device-width"><title>${title}</title><link rel=icon href="data:,">${body}`;
const good = { "/": page('<a href="/about">About</a>'), "/about": page('<a href="/">Home</a>') };
const bad = { "/": page('<a href="/wide">w</a><a href="/script">s</a><a href="/gone">g</a><a href="/pic">p</a><a href="/empty">e</a>' + [1, 2, 3, 4, 5, 6].map((n) => `<a href="/items/${n}">${n}</a>`).join("")),
  "/wide": page('<div class="table" style="width:700px">wide</div>'), "/script": page("hi<script>nope()</script>"), "/pic": page('pic<img src="/none.png">'), "/empty": page(""), ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`/items/${n}`, page("item")])) };
async function smoke(pages, ...more) {
  const server = createServer((q, r) => { const p = pages[q.url]; r.writeHead(p ? 200 : 404, { "content-type": "text/html" }).end(p ?? page("none")); }); await new Promise((r) => server.listen(0, r));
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
