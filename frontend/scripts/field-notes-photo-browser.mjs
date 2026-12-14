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

async function run(mobile, pairing = false) {
  const companion = { ...fern, id: 4, name: "Fixture companion", latestPhotoUrl: photo("portrait2") };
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
    const portrait = path === photo("portrait2") || path === photo("portrait") || path === photo("history2");
    let body = path === base ? (pairing ? [fern, companion, cactus, photoLess] : plants) : path === base + "/1" ? { ...fern, photoUrl: fern.latestPhotoUrl, photos: history, history: [], updates: [], watering: {}, careReminderDue: false } : null;
    if (svg) {
      const leaves = portrait
        ? '<ellipse cx="225" cy="135" rx="90" ry="66" fill="#32703d"/><ellipse cx="170" cy="205" rx="40" ry="24" fill="#508745"/><path d="M225 135v485" stroke="#5a452b" stroke-width="9"/><path d="M105 610h245l-24 135H130z" fill="#96331f"/><ellipse cx="227" cy="614" rx="123" ry="27" fill="#443022"/>'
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
  const visibleSrc = `${frame}?.querySelector('figure img[fetchpriority=high]')`;
  const select = (label) => `document.querySelector('[aria-label=${JSON.stringify(label)}]')`;
  await send("Page.navigate", { url: route });
  await until(`${nav} && ${select("Open journal for Fixture fern")}`);
  await js(`${nav}.click()`);
  if (pairing) {
    const photos = `${frame}?.querySelectorAll('figure img[fetchpriority=high]')`;
    const srcAt = index => `${photos}?.[${index}]?.getAttribute('src')`;
    await until(`${photos}?.length === 2 && ${srcAt(0)} === '${fern.latestPhotoUrl}' && ${srcAt(1)} === '${companion.latestPhotoUrl}'`);
    assert.equal(await js(`${frame}.querySelectorAll('img').length`), 2, "paired layout doesn't use a blurred backdrop");
    await until(`[...${photos}].every(i => i.naturalHeight > 0 && i.style.objectPosition)`);
    assert.ok(await js(`(() => {
      const [a, b] = [...${photos}].map(i => i.getBoundingClientRect());
      return Math.abs(a.left) < 1 && Math.abs(b.right - innerWidth) < 1 &&
        Math.abs(a.right - b.left) < 1 && [a, b].every(r => r.top === 0 && r.height === innerHeight);
    })()`), "both portraits fill the viewport edge to edge without buffers");
    assert.ok(await js(`parseFloat(${photos}[0].style.objectPosition.split(" ")[1]) < 10`), "the crop favors the leaves at the top");
    await until("window.__plantedFrameTimers.size === 1");
    await js("window.__plantedFrameTimers.values().next().value()");
    await until(`${photos}?.length === 1 && ${srcAt(0)} === '${cactus.latestPhotoUrl}'`);
    await js(`${select("Previous photo")}.click()`);
    await until(`${photos}?.length === 2 && ${srcAt(0)} === '${fern.latestPhotoUrl}'`);
    await viewport(390, 844);
    await until(`${photos}?.length === 1`);
    await viewport(1366, 768);
    await until(`${photos}?.length === 2`);
    await js(`${select("Next plant")}.click()`);
    await until(`${photos}?.length === 1 && ${srcAt(0)} === '${cactus.latestPhotoUrl}'`);
    console.log("Paired portrait framing: distinct photos, no blur, single landscape, Next/Previous, timer, orientation PASS");
    await command("Target.closeTarget", { targetId });
    handlers.delete(sessionId);
    return;
  }

  await until(`${visibleSrc}?.getAttribute('src') === '${fern.latestPhotoUrl}' && ${visibleSrc}?.naturalHeight === 800`);
  assert.equal(await js(`getComputedStyle(${visibleSrc}).objectFit`), "cover");
  assert.equal(await js(`${frame}.querySelector('figcaption time').dateTime`), fern.latestPhotoAt);
  assert.equal(await js(`getComputedStyle(${select("Next plant")}).backgroundColor`), "rgba(17, 24, 16, 0.42)");
  const aperture = (axis) => `${visibleSrc}.getBoundingClientRect().${axis}`;
  const retained = (axis) => `(() => {
    const image = ${visibleSrc};
    const {width, height} = image.getBoundingClientRect();
    return "${axis}" === "y"
      ? (height / width) / (image.naturalHeight / image.naturalWidth)
      : (width / height) / (image.naturalWidth / image.naturalHeight);
  })()`;
  const cropStart = (axis) => `((1 - Math.min(1, ${retained(axis)})) *
    parseFloat(getComputedStyle(${visibleSrc}).objectPosition.split(" ")[${axis === "x" ? 0 : 1}]) / 100)`;
  if (!mobile) {
    await until(`${aperture("width")} < innerWidth * 0.9 && ${retained("y")} >= 0.69`);
    assert.ok(await js(`${cropStart("y")} <= 69 / 800`), "portrait framing keeps the top of the foliage, not just the pot");
    assert.equal(await js(`${frame}.querySelectorAll('img').length`), 2);
  }
  await until("window.__plantedFrameTimers.size === 1");
  const previous = select("Previous photo");
  assert.equal(await js(`${previous}.getBoundingClientRect().height >= 44`), true);
  // Back wraps on the first slide, then Next takes us back, without exiting.
  await js(`${previous}.click()`);
  await until(`${visibleSrc}?.getAttribute('src') === '${cactus.latestPhotoUrl}' && ${visibleSrc}?.naturalWidth === 820`);
  assert.equal(await js("location.pathname"), "/field-notes/frame");
  if (mobile) {
    await until(`${aperture("height")} < innerHeight * 0.9 && ${retained("x")} >= 0.69`);
    assert.ok(await js(`${cropStart("x")} + ${retained("x")} >= 769 / 820`), "phone framing keeps the rightmost foliage");
    await viewport(844, 390);
    await until(`${aperture("height")} >= 300`);
  }
  await js(`${select("Next plant")}.click()`);
  await until(`${visibleSrc}?.getAttribute('src') === '${fern.latestPhotoUrl}' && ${visibleSrc}?.naturalHeight === 800`);
  await until("window.__plantedFrameTimers.size === 1");
  await js("window.__plantedFrameTimers.values().next().value()");
  await until(`${visibleSrc}?.getAttribute('src') === '${cactus.latestPhotoUrl}'`);
  await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))");
  await until(`${visibleSrc}?.getAttribute('src') === '${fern.latestPhotoUrl}'`);
  if (!mobile) {
    async function click(expression) {
      const point = await js(`(() => {
        const rect = ${expression}.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
      }
    }
    const enter = select("Enter full screen");
    async function openFullscreen() {
      await click(enter);
      await until(`document.fullscreenElement === ${frame} && ${select("Exit full screen")}`);
      assert.equal(await js(`Boolean(${select("Exit Frame Mode")})`), false);
    }
    async function verifyFullscreenExit() {
      await until(`document.fullscreenElement === null && ${enter} && ${select("Next plant")}`);
      assert.equal(await js("location.pathname"), "/field-notes/frame");
      assert.equal(await js(`${visibleSrc}.getAttribute('src')`), fern.latestPhotoUrl);
    }
    await openFullscreen();
    await click(visibleSrc);
    await verifyFullscreenExit();
    await openFullscreen();
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await verifyFullscreenExit();
    await openFullscreen();
    await js("document.exitFullscreen()");
    await verifyFullscreenExit();
    console.log("Native fullscreen: mouse click, Escape, and browser exit restore the same slide and controls PASS");
  }
  assert.equal(requests.some((path) => path.startsWith(base + "/") || path.startsWith("/api/plants")), false);
  if (mobile) {
    await viewport(390, 844);
    await js(`${select("Exit Frame Mode")}.click()`);
  } else {
    await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  }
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
    // A browser denying pixel access should show the full photo without cropping.
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `
      CanvasRenderingContext2D.prototype.getImageData = () => {
        throw new DOMException("Pixel access denied", "SecurityError");
      };
    ` });
    await send("Page.navigate", { url: route + "/frame" });
    await until(`${visibleSrc}?.naturalHeight === 800 && ${aperture("width")} < innerWidth * 0.6`);
    assert.ok(Math.abs((await js(retained("y"))) - 1) < 0.01);
    assert.equal(await js(`getComputedStyle(${visibleSrc}).objectPosition`), "50% 50%");
    assert.equal(await js(`getComputedStyle(${visibleSrc}).objectFit`), "cover");
  }
  console.log(`${mobile ? "Phone emulation with rotation/swipe" : "Desktop"}: gallery launch, subject-aware crops, ten-minute slide, next/previous, wrap, Escape and touch exit, list-only data, dedicated album and focus restore PASS`);
  await command("Target.closeTarget", { targetId });
  handlers.delete(sessionId);
}

async function runIntakeTile() {
  const { targetId } = await command("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await command("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => command(method, params, sessionId);
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.intakeIdentifyCount = 0;
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (path, init) => {
      if (String(path).endsWith("/identify")) {
        window.intakeIdentifyCount++;
        return Promise.resolve(new Response(JSON.stringify({
          candidates: [{name:"Fixture species", rank:"SPECIES", distinguishingFeature:"Look at the leaf shape."}],
          tentative: true,
        })));
      }
      return nativeFetch(path, init);
    };
  ` });
  async function js(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      if (await js(`Boolean(${expression})`)) return;
      await new Promise(resolve => setTimeout(resolve,100));
    }
    throw Error("Timed out: " + expression);
  }
  const button = "document.querySelector('.fn-intake-preview')";
  const dialog = "document.querySelector('.fn-intake-chooser:modal')";
  const camera = `${dialog}.querySelector('input[capture="environment"]')`;
  const files = `${dialog}.querySelector('input[type="file"]:not([capture])')`;
  const draft = `${button}.querySelector('img')`;
  const choose = input => js(`(() => {
    const el=${input};
    const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII='),c=>c.charCodeAt(0));
    const selection = new DataTransfer();
    selection.items.add(new File([bytes], "fixture.png", {type:"image/png"}));
    el.files = selection.files;
    el.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await send("Page.navigate", {url: route + "/add"});
  await until(`${button}?.textContent.includes("One plant, good light")`);
  // The intake tile renders on the server before its onClick handler hydrates.
  await until(`${dialog} || (${button}.click(), ${dialog})`);
  assert.ok(await js(`${camera}.accept === ${files}.accept && !${files}.hasAttribute("capture")`));
  await choose(camera);
  await until(`!${dialog} && ${draft}?.naturalWidth === 1`);
  assert.equal(await js("window.intakeIdentifyCount"), 0);
  const source = await js(`${draft}.src`);
  await js(`${button}.click()`);
  await until(dialog);
  await js(`${dialog}.querySelector("button").click()`);
  await until(`!${dialog}`);
  assert.equal(await js(`${draft}.src`), source);
  await js(`${button}.click()`);
  await until(dialog);
  await js(`${dialog}.querySelector('input[type="checkbox"]').click()`);
  await choose(files);
  const suggestion = "document.querySelector('[aria-label=\"Use Fixture species\"]')";
  await until(`!${dialog} && ${draft}?.naturalWidth === 1 && ${draft}.src !== ${JSON.stringify(source)} && ${suggestion}`);
  assert.equal(await js("window.intakeIdentifyCount"), 1);
  assert.equal(await js("document.querySelector('#intake-species').value"), "");
  await js(`${suggestion}.click()`);
  await until(`document.querySelector('#intake-species')?.value === "Fixture species"`);
  console.log("Mobile Add Plant tile: camera input, file input, cancel, draft preview, and optional identification PASS");
  await command("Target.closeTarget", { targetId });
}

try {
  await run(false);
  await run(true);
  await run(false, true);
  await runIntakeTile();
} finally {
  clearTimeout(safetyTimer);
  chrome.kill("SIGTERM");
  await stopped;
  await rm(profile, { recursive: true, force: true, maxRetries: 7, retryDelay: 120 });
}
