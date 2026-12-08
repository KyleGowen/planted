/**
 * Read-only desktop check for the isolated restore, never for the live app.
 * The browser may fetch only the loopback preview and static/data URLs.
 * No plant names, image URLs, or journal contents are printed.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const origin = new URL(process.env.FIELD_NOTES_REHEARSAL_URL);
assert.equal(process.env.PLANTED_E2E_CONFIRM_RESTORED_COPY, "yes");
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(origin.protocol, "http:");
assert.ok(Number(origin.port) >= 1024);
assert.ok(!["23000", "23001", "23002", "23010", "28080", "28081", "28082", "28083"].includes(origin.port),
  "Only use the randomly assigned rehearsal URL, never the demo or main app");
const profile = await mkdtemp(join(tmpdir(), "planted-restore-chrome-"));
const ch = spawn(process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ["--headless", "--no-first-run", "--disable-background-networking", "--disable-extensions",
   "--no-default-browser-check", "--remote-debugging-pipe", "--user-data-dir=" + profile, "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
let seq = 0, buffer = "", blockedExternal = 0;
const pending = new Map();
const timer = setTimeout(() => { ch.kill(); process.exitCode = 1; }, 90_000);
function cmd(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, [resolve, reject]);
    ch.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0", (err) => {
      if (err && pending.delete(id)) reject(err);
    });
  });
}
ch.once("exit", () => {
  for (const [, reject] of pending.values()) reject(Error("Chrome exited"));
  pending.clear();
});
ch.stdio[4].setEncoding("utf8").on("data", data => {
  buffer += data;
  while (buffer.includes("\0")) {
    const i = buffer.indexOf("\0");
    const msg = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    if (msg.method === "Fetch.requestPaused") {
      const { request, requestId } = msg.params;
      const url = new URL(request.url);
      const allow = request.method === "GET" && (url.origin === origin.origin || url.protocol === "data:");
      if (!allow) blockedExternal++;
      void cmd(allow ? "Fetch.continueRequest" : "Fetch.failRequest",
        allow ? { requestId } : { requestId, errorReason: "BlockedByClient" }, msg.sessionId).catch(() => {});
    }
    const slot = pending.get(msg.id);
    if (slot) {
      pending.delete(msg.id);
      if (msg.error) slot[1](Error(msg.error.message));
      else slot[0](msg.result);
    }
  }
});
try {
  const { targetId } = await cmd("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cmd("Target.attachToTarget", { targetId, flatten: true });
  const c = (m, p) => cmd(m, p, sessionId);
  await c("Page.enable");
  await c("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  const viewport = (width, height) =>
    c("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await viewport(1440, 1000);
  const js = async (expression) => {
    const result = await c("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw Error("Browser assertion evaluation failed");
    return result.result.value;
  };
  async function until(expression, what) {
    for (let i = 0; i < 200; i++) {
      if (await js(expression)) return;
      await wait(80);
    }
    assert.fail("Timed out waiting for " + what);
  }
  await c("Page.navigate", { url: new URL("/field-notes", origin).href });
  await until("document.querySelectorAll('.fn-card').length > 15", "restored gallery");
  const count = await js("document.querySelectorAll('.fn-card').length");
  await until("Array.from(document.querySelectorAll('.fn-card img')).some(el => el.naturalWidth > 0)", "a restored local photo");
  const expandedWidth = await js("document.querySelector('.fn-grid').getBoundingClientRect().width");
  await js("document.querySelector('.fn-sidebar-toggle').click()");
  await until("document.querySelector('.fn-sidebar-toggle').getAttribute('aria-expanded') === 'false'", "collapsed sidebar");
  assert.ok((await js("document.querySelector('.fn-grid').getBoundingClientRect().width")) > expandedWidth + 150);
  await viewport(1050, 900);
  assert.ok(await js(`(() => {
    const heading = [...document.querySelectorAll('.fn-card h2')].reduce((a, b) => a.textContent.length > b.textContent.length ? a : b);
    return getComputedStyle(heading).overflowWrap === 'anywhere' &&
      heading.getBoundingClientRect().right <= heading.closest('.fn-card').getBoundingClientRect().right &&
      document.documentElement.scrollWidth <= innerWidth + 1;
  })()`));
  assert.ok(await js(`(async () => {
    const catalog = await fetch('/api/field-notes/plants').then(r => r.json());
    const local = catalog.find(p => ['/images/', '/api/field-notes/photos/'].some(prefix => p.latestPhotoUrl?.startsWith(prefix)));
    const journal = local && document.querySelector('.fn-card a[href="/field-notes/' + local.id + '"]');
    journal?.click();
    return Boolean(journal);
  })()`));
  await until("!!document.querySelector('.fn-detail-grid')", "restored journal");
  assert.equal(await js("document.querySelector('.fn-sidebar-toggle').getAttribute('aria-expanded')"), "false");
  await until("!!document.querySelector('.fn-hero img')?.naturalWidth", "restored journal photo");
  assert.equal(await js("getComputedStyle(document.querySelector('.fn-hero img')).objectFit"), "contain");
  assert.ok(await js("document.documentElement.scrollWidth <= innerWidth + 1"));
  const narrow = await js("document.querySelector('.fn-detail-grid').getBoundingClientRect().width");
  await js("document.querySelector('.fn-sidebar-toggle').click()");
  await until("document.querySelector('.fn-sidebar-toggle').getAttribute('aria-expanded') === 'true'", "reopened sidebar");
  assert.ok((await js("document.querySelector('.fn-detail-grid').getBoundingClientRect().width")) < narrow - 130);
  await cmd("Target.closeTarget", { targetId });
  console.log(`Restored desktop: ${count} plant cards; gallery/journal expand; long names wrap; local photo loads whole. Blocked ${blockedExternal} non-preview request(s).`);
} finally {
  clearTimeout(timer);
  ch.kill("SIGTERM");
  await wait(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
