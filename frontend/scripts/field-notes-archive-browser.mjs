/** End-to-end archive verification. Only run against the disposable synthetic archive test stack. */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const origin = "http://127.0.0.1:23001";
const base = origin + "/api/field-notes";
const fixture = "Archive Gate Fern";
async function read(path) {
  const response = await fetch(base + path);
  assert.equal(response.status, 200);
  return response.json();
}
const catalog = await read("/plants");
assert.equal(process.env.PLANTED_E2E_CONFIRM_SYNTHETIC, "yes");
assert.deepEqual(catalog.map(p => p.name), [fixture, "Archive Gate Palm"]);
const fern = catalog[0];
const reminderId = "b60ada59-4daa-4414-a85b-c26d257a58eb";
const snapshot = await read("/plants/" + fern.id);
assert.ok(snapshot.history.some(item => item.note === "Archive history fixture"));
assert.ok(snapshot.latestPhotoUrl);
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
  const {targetId} = await command("Target.createTarget", {url: "about:blank"});
  const {sessionId} = await command("Target.attachToTarget", {targetId, flatten: true});
  const send = (method, params) => command(method, params, sessionId);
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: mobile ? 390 : 1440, height: mobile ? 844 : 810, mobile, deviceScaleFactor: 1,
  });
  const js = async expression => {
    const result = await send("Runtime.evaluate", {expression, returnByValue:true, awaitPromise:true});
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
    return result.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 100; i++) {
      if (await js(`Boolean(${expression})`)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error("Timeout: " + expression);
  };
  const dialog = "document.querySelector('dialog[open].fn-archive-dialog')";
  const launch = "document.querySelector('.fn-remove-plant')";
  const card = "document.querySelector('[aria-label=\"Open journal for Archive Gate Fern\"]')";
  await send("Page.navigate", {url: origin + "/field-notes/" + fern.id});
  await until(launch);
  await js(launch + ".click()");
  await until(dialog);
  await js(dialog + ".querySelector('button').click()");
  await until("!" + dialog);
  assert.ok((await read("/plants")).some(p => p.id === fern.id));
  await js(launch + ".click()");
  await until(dialog);
  await js(dialog + ".querySelector('.fn-remove-confirm').click()");
  await until(`location.pathname === '/field-notes' && !${card} && document.querySelector('.fn-archive summary')`);
  assert.ok(!(await read("/plants")).some(p => p.id === fern.id));
  assert.ok((await read("/archived-plants")).some(p => p.id === fern.id));
  assert.ok(!JSON.stringify(await read("/reminders")).includes(reminderId));
  await js("document.querySelector('.fn-archive summary').click()");
  const restore = "document.querySelector('[aria-label=\"Restore Archive Gate Fern\"]')";
  await until(restore);
  await js(restore + ".click()");
  await until(card);
  assert.ok(!(await read("/archived-plants")).some(p => p.id === fern.id));
  assert.ok(JSON.stringify(await read("/reminders")).includes(reminderId));
  const after = await read("/plants/" + fern.id);
  assert.deepEqual(after.history, snapshot.history);
  assert.deepEqual(after.photos, snapshot.photos);
  assert.equal(after.description, snapshot.description);
  await command("Target.closeTarget", {targetId});
  console.log(`${mobile ? "Phone size" : "Desktop"}: cancel, archive, reminders hidden, restore, photos and history retained PASS`);
}

try { await run(false); await run(true); } finally {
  clearTimeout(safetyTimer);
  chrome.kill("SIGTERM");
  await stopped;
  await rm(profile, {recursive:true, force:true, maxRetries:7, retryDelay:120});
}
