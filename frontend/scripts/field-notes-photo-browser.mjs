/** Read-only Chromium regression test: every API and image response is synthetic. */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const origin = "http://127.0.0.1:23001";
const route = origin + "/field-notes";
const base = "/api/field-notes/plants";
const photo = (id) => `/images/field-photo-${id}.svg`;
const fern = { id: 1, name: "Fixture fern", location: "Hall", photoUrl: photo("illustration"), latestPhotoUrl: photo("portrait"), latestPhotoAt: "2026-12-05T20:00:00Z" };
const cactus = { id: 2, name: "Fixture cactus", location: "Desk", photoUrl: photo("landscape"), latestPhotoUrl: photo("landscape") };
const photoLess = { id: 3, name: "Fixture undecorated", photoUrl: photo("illustration"), latestPhotoUrl: null };
const plants = [fern, cactus, photoLess];
const history = [
  { photoUrl: fern.latestPhotoUrl, createdAt: "2026-12-05T20:00:00Z" },
  { photoUrl: photo("history2"), createdAt: "2026-12-02T20:00:00Z" },
  { photoUrl: photo("history1"), createdAt: "2026-11-22T20:00:00Z" },
];
const profile = await mkdtemp(join(tmpdir(), "planted-photo-chrome-"));
const chrome = spawn(process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless", "--remote-debugging-pipe", "--disable-extensions", "--disable-background-networking",
  "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + profile, "about:blank",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
const pending = new Map(), handlers = new Map();
let id = 0, buffer = "";
function command(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const requestId = ++id;
    pending.set(requestId, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id: requestId, method, params, sessionId }) + "\0");
  });
}
chrome.stdio[4].setEncoding("utf8").on("data", (chunk) => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf("\0")) >= 0;) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (!message.id) { handlers.get(message.sessionId)?.(message); continue; }
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request?.reject(Error(message.error.message));
    else request?.resolve(message.result);
  }
});
const stopped = new Promise((resolve) => chrome.once("exit", resolve));
chrome.once("exit", () => { for (const request of pending.values()) request.reject(Error("Chrome exited.")); });
const safetyTimer = setTimeout(() => chrome.kill("SIGTERM"), 155_000);

async function run(mobile) {
  const requests = [];
  const { targetId } = await command("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await command("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => command(method, params, sessionId);
  handlers.set(sessionId, (event) => {
    if (event.method !== "Fetch.requestPaused") return;
    const { requestId, request } = event.params;
    const path = new URL(request.url).pathname;
    requests.push(path);
    const svg = path.endsWith(".svg");
    const portrait = path === photo("portrait") || path === photo("history2");
    let body = path === base ? plants : path === base + "/1" ? { ...fern, photoUrl: fern.latestPhotoUrl, photos: history, history: [], updates: [], watering: {}, careReminderDue: false } : null;
    if (svg) {
      const leaves = portrait
        ? '<ellipse cx="225" cy="135" rx="90" ry="66" fill="#32703d"/><ellipse cx="170" cy="205" rx="40" ry="24" fill="#508745"/><path d="M225 135v110" stroke="#315a32" stroke-width="10"/>'
        : '<ellipse cx="695" cy="220" rx="74" ry="80" fill="#32703d"/><ellipse cx="635" cy="153" rx="30" ry="23" fill="#508745"/><path d="M695 180v144" stroke="#315a32" stroke-width="10"/>';
      body = `<svg xmlns="http://www.w3.org/2000/svg" width="${portrait ? 450 : 820}" height="${portrait ? 800 : 460}"><rect width="100%" height="100%" fill="#e2d9cf"/>${leaves}</svg>`;
    }
    const encoded = Buffer.from(typeof body === "string" ? body : JSON.stringify(body)).toString("base64");
    void send("Fetch.fulfillRequest", {
      requestId, responseCode: body === null ? 404 : 200, body: encoded,
      responseHeaders: [{ name: "Content-Type", value: svg ? "image/svg+xml" : "application/json" }],
    }).catch(() => {});
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: origin + "/api/*" }, { urlPattern: origin + "/images/*" }] });
  const viewport = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await viewport(mobile ? 390 : 1366, mobile ? 844 : 768);
  if (mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__plantedFrameTimers = new Map();
    let frameId = -1;
    const originalSet = window.setTimeout.bind(window);
    const originalClear = window.clearTimeout.bind(window);
    window.setTimeout = (callback, ms, ...args) => {
      if (ms !== 600000) return originalSet(callback, ms, ...args);
      const id = frameId--;
      window.__plantedFrameTimers.set(id, () => { window.__plantedFrameTimers.delete(id); callback(...args); });
      return id;
    };
    window.clearTimeout = (id) => id < 0 ? window.__plantedFrameTimers.delete(id) : originalClear(id);
  ` });
  async function js(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async function until(expression, timeout = 22000) {
    for (const stop = Date.now() + timeout; Date.now() < stop;) {
      try { const found = await js(`Boolean(${expression})`); if (found) return found; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error(`Timed out waiting for ${expression}\n${await js("document.body.innerText")}`);
  }
  const nav = `[...document.querySelectorAll('a[aria-label="Frame mode"]')].find(a => a.getClientRects().length)`;
  const frame = `document.querySelector('main[aria-label="Window Light frame mode"]')`;
  const visibleSrc = `${frame}?.querySelector('figure img')`;
  const select = (label) => `document.querySelector('[aria-label=${JSON.stringify(label)}]')`;
  await send("Page.navigate", { url: route });
  await until(`${nav} && ${select("Open journal for Fixture fern")}`);
  await js(`${nav}.click()`);
  await until(`${visibleSrc}?.getAttribute('src') === '${fern.latestPhotoUrl}' && ${visibleSrc}?.naturalHeight === 800`);
  assert.equal(await js(`getComputedStyle(${visibleSrc}).objectFit`), "cover");
  assert.equal(await js(`${frame}.querySelector('figcaption time').dateTime`), fern.latestPhotoAt);
  assert.equal(await js(`${frame}.querySelectorAll('img').length`), 1);
  assert.equal(await js(`getComputedStyle(${select("Next plant")}).backgroundColor`), "rgba(17, 24, 16, 0.42)");
  const crop = (axis) => `parseFloat(getComputedStyle(${visibleSrc}).objectPosition.split(" ")[${axis}])`;
  if (!mobile) await until(`${crop(1)} < 35`);
  await until("window.__plantedFrameTimers.size === 1");
  await js("window.__plantedFrameTimers.values().next().value()");
  await until(`${visibleSrc}?.getAttribute('src') === '${cactus.latestPhotoUrl}' && ${visibleSrc}?.naturalWidth === 820`);
  assert.equal(await js(`getComputedStyle(${visibleSrc}).objectFit`), "cover");
  if (mobile) {
    await until(`${crop(0)} > 65`);
    await viewport(844, 390);
    await until(`${crop(0)} === 50`);
  }
  if (mobile) await js(`${select("Next plant")}.click()`);
  else await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
  await until(`${visibleSrc}?.getAttribute('src') === '${fern.latestPhotoUrl}' && ${visibleSrc}?.naturalHeight === 800`);
  await until(`${crop(1)} < 35`);
  assert.equal(requests.some((path) => path.startsWith(base + "/") || path.startsWith("/api/plants")), false);
  if (mobile) await viewport(390, 844);
  const back = select("Back to gallery");
  assert.equal(await js(`${back}.textContent.trim()`), "Back");
  assert.equal(await js(`${back}.getBoundingClientRect().height >= 44`), true);
  assert.equal(await js(`${back}.getBoundingClientRect().left < 50`), true);
  await js(`${back}.click()`);
  await until(`location.pathname === '/field-notes' && ${select("Open journal for Fixture fern")}`);
  if (mobile) await viewport(390, 844);
  await js(`${select("Open journal for Fixture fern")}.click()`);
  const hero = select("Open photo viewer for Fixture fern");
  await until(`${hero} && [...document.querySelectorAll('h2')].some(el => el.textContent === 'Photo history')`);
  await js(`${hero}.focus(); ${hero}.click()`);
  await until(`document.querySelector('dialog[open] img')?.naturalHeight === 800`);
  assert.equal(await js(`getComputedStyle(document.querySelector('dialog[open] img')).objectFit`), "contain");
  const albumImage = "document.querySelector('dialog[open] img')";
  if (mobile) {
    const stage = await js(`(() => { const r = ${albumImage}.getBoundingClientRect(); return { x: Math.floor(r.width * .8 + r.left), y: Math.floor(r.height / 2 + r.top) }; })()`);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [stage] });
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: stage.x - 65, y: stage.y }] });
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: stage.x - 130, y: stage.y }] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
  }
  await until(`${albumImage}?.getAttribute('src') === '${photo("history2")}'`);
  await js(`${select("Older photo")}.click()`);
  await until(`${albumImage}?.getAttribute('src') === '${photo("history1")}'`);
  assert.equal(await js(`${select("Older photo")}.getAttribute('aria-disabled')`), "true");
  await js(`${select("Close photo viewer")}.click()`);
  await until(`!document.querySelector('dialog[open]') && document.activeElement === ${hero}`);
  assert.equal(requests.filter((path) => path.startsWith(base + "/")).every((path) => path === base + "/1"), true);
  if (!mobile) {
    // A browser denying pixel access should still show a centered full-bleed photo.
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `
      CanvasRenderingContext2D.prototype.getImageData = () => {
        throw new DOMException("Pixel access denied", "SecurityError");
      };
    ` });
    await send("Page.navigate", { url: route + "/frame" });
    await until(`${visibleSrc}?.naturalHeight === 800`);
    assert.equal(await js(`getComputedStyle(${visibleSrc}).objectPosition`), "50% 50%");
    assert.equal(await js(`getComputedStyle(${visibleSrc}).objectFit`), "cover");
  }
  console.log(`${mobile ? "Phone emulation with rotation/swipe" : "Desktop"}: gallery launch, subject-aware crops, ten-minute slide, next/wrap, Back to gallery, list-only data, dedicated album and focus restore PASS`);
  await command("Target.closeTarget", { targetId });
  handlers.delete(sessionId);
}

try {
  await run(false);
  await run(true);
} finally {
  clearTimeout(safetyTimer);
  chrome.kill("SIGTERM");
  await stopped;
  await rm(profile, { recursive: true, force: true, maxRetries: 7, retryDelay: 120 });
}
