/** Real Chromium + HTTP check, restricted to the isolated fixture on loopback. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.PLANTED_E2E_CONFIRM_SYNTHETIC !== "yes")
  throw Error("Set PLANTED_E2E_CONFIRM_SYNTHETIC=yes for the isolated synthetic fixture only.");
const origin = new URL(process.env.FIELD_NOTES_TEST_URL ?? "http://127.0.0.1:23002");
if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || origin.port !== "23002")
  throw Error("Use the isolated loopback fixture on port 23002.");
const api = new URL("/api/field-notes/plants", origin);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=", "base64");
const list = async () => fetch(api).then((r) => r.json());
assert.equal((await list()).find((p) => p.id === 1)?.name, "Window fern");
const initialCount = (await list()).length;
const temp = await mkdtemp(join(tmpdir(), "planted-intake-fixture-"));
const photo = join(temp, "plant.png");
await writeFile(photo, png);

const ch = spawn(process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ["--headless", "--remote-debugging-pipe", "--disable-background-networking", "--disable-extensions",
   "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + join(temp, "chrome"), "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
const pending = new Map();
let seq = 0, buffer = "";
const timeout = setTimeout(() => ch.kill("SIGTERM"), 90000);
ch.stdio[4].setEncoding("utf8").on("data", (chunk) => {
  buffer += chunk;
  for (let i = buffer.indexOf("\0"); i >= 0; i = buffer.indexOf("\0")) {
    const msg = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    const next = pending.get(msg.id);
    if (next) {
      pending.delete(msg.id);
      if (msg.error) next.reject(Error(msg.error.message));
      else next.resolve(msg.result);
    }
  }
});
ch.on("exit", () => {
  for (const { reject } of pending.values()) reject(Error("Chrome exited."));
  pending.clear();
});
function cmd(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ch.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}
async function ready(check, label) {
  for (let n = 0; n < 100; n++) {
    const result = await check();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw Error("Timed out: " + label);
}
async function post(fields, url = api) {
  const data = new FormData();
  data.set("photo", new Blob([png], { type: "image/png" }), "plant.png");
  for (const [key, val] of Object.entries(fields)) data.set(key, val);
  return fetch(url, { method: "POST", body: data });
}
async function run(phone) {
  const { targetId } = await cmd("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cmd("Target.attachToTarget", { targetId, flatten: true });
  const c = (method, params) => cmd(method, params, sessionId);
  const result = (expression) => c("Runtime.evaluate", { expression, returnByValue: true })
    .then(({ result, exceptionDetails }) => {
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    });
  const click = (selector) => result(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const clickButton = (text) => result(`[...document.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === ${JSON.stringify(text)}
  ).click()`);
  const fill = (selector, value) => result(`(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value")
      .set.call(e, ${JSON.stringify(value)});
    e.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const chooseFile = async (selector) => {
    const { root } = await c("DOM.getDocument", { depth: -1 });
    const { nodeId } = await c("DOM.querySelector", { nodeId: root.nodeId, selector });
    await c("DOM.setFileInputFiles", { nodeId, files: [photo] });
  };
  const candidateNames = () => result(`[...document.querySelectorAll(".fn-identification-candidates strong")]
    .map((candidate) => candidate.textContent)`);
  const { width, height } = phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 };
  await c("Page.enable", {});
  await c("Runtime.enable", {});
  await c("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: phone });
  await c("Page.navigate", { url: new URL("/field-notes", origin).href });
  const addLink = phone ? '.fn-gallery-mobile a[href="/field-notes/add"]' : '.fn-gallery-add';
  await ready(() => result(`Boolean(document.querySelector(${JSON.stringify(addLink)})?.getClientRects().length)`), "visible Add plant link");
  await click(addLink);
  await ready(() => result('document.querySelector("h1")?.textContent === "Add a plant"'), "intake");
  assert(await result("document.documentElement.scrollWidth <= window.innerWidth"));

  await chooseFile(".fn-intake-photo > .fn-intake-photo-options .fn-intake-secondary input");
  await ready(() => result('Boolean(document.querySelector(".fn-intake-preview img"))'), "photo preview");
  const name = phone ? "Fixture unknown phone" : "Fixture corrected desktop";
  if (phone) {
    assert.equal(await result('document.querySelector("#intake-species").value'), "");
    await click("#intake-unknown");
  } else {
    await clickButton("Suggest species from photo");
    await ready(() => result('document.querySelector(".fn-identification-candidates") !== null'), "ranked plant suggestions");
    assert.deepEqual(await candidateNames(), ["Monstera deliciosa", "Monstera adansonii", "Philodendron"]);
    assert.equal(await result('document.querySelector("#intake-species").value'), "");
    await click('[aria-label="Use Philodendron"]');
    assert.equal(await result('document.querySelector("#intake-species").value'), "Philodendron");
    await fill("#intake-species", "Corrected fixture species");
  }
  await fill("#intake-name", name);
  await fill("#intake-location", "Synthetic shelf");
  await fill("#intake-note", "First fixture observation");
  await click(".fn-intake-footer button");
  const plantPath = await ready(() => result('/^\\/field-notes\\/\\d+$/.test(location.pathname) && location.pathname'), "redirect to journal");
  const detailUrl = api.href + "/" + plantPath.split("/").at(-1);
  const readDetail = () => fetch(detailUrl).then((r) => r.json());
  const detail = await readDetail();
  assert.equal(detail.name, name);
  assert.equal(detail.species ?? null, phone ? null : "Corrected fixture species");
  assert.equal(detail.history[0].note, "First fixture observation");
  assert.equal(detail.history[0].photoUrl, detail.photoUrl);
  const media = await fetch(new URL(detail.photoUrl, origin));
  assert.equal(media.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), png);
  if (phone) {
    await ready(() => result('document.querySelector(".fn-detail-heading")?.textContent.includes("Species unknown")'), "unknown species in journal");
    await click(".fn-plant-details button");
    await clickButton("Suggest species from photo");
    await ready(() => result('document.querySelector(".fn-identification-candidates") !== null'), "saved photo proposals");
    assert.deepEqual(await candidateNames(), ["Monstera deliciosa", "Monstera adansonii", "Philodendron"]);
    assert.equal((await readDetail()).species ?? null, null);

    await click(".fn-identification summary");
    await fill(".fn-identification textarea", "[fixture:no-match]");
    await clickButton("Try identification again");
    await ready(() => result('document.querySelector(".fn-identification-tip")?.textContent.includes("Photograph a leaf")'), "next photo guidance when there is no reliable match");
    assert.deepEqual(await candidateNames(), []);

    await fill(".fn-identification textarea", "[fixture:two-views]");
    await chooseFile('.fn-identification input[type="file"]:not([capture])');
    await ready(() => result('document.querySelector(".fn-identification-filename")?.textContent'), "detail photo");
    await clickButton("Try identification again");
    await ready(() => result('document.querySelector(".fn-identification [role=status]")?.textContent === "Likely match"'), "refined result from two photos and clues");
    assert.deepEqual(await candidateNames(), ["Monstera adansonii"]);
    await click('[aria-label="Use Monstera adansonii"]');
    assert.equal(await result('document.querySelector("#fn-plant-species").value'), "Monstera adansonii");
    assert.equal((await readDetail()).species ?? null, null);
    await fill(".fn-identification textarea", "[fixture:credits-exhausted]");
    await clickButton("Try identification again");
    await ready(() => result('document.querySelector(".fn-identification [role=alert]")?.textContent.includes("credit balance is empty")'), "depleted credit explanation");
    assert.equal(await result('document.querySelector("#fn-plant-species").value'), "Monstera adansonii");
    assert.equal((await readDetail()).species ?? null, null);
    await fill("#fn-plant-species", "Corrected saved species");
    await clickButton("Save details");
    await ready(() => result('document.querySelector(".fn-detail-heading i")?.textContent === "Corrected saved species"'), "updated journal species");
    const saved = await readDetail();
    assert.equal(saved.species, "Corrected saved species");
    assert.equal((await list()).find((p) => p.id === saved.id).species, saved.species);
    assert.equal(saved.name, detail.name);
    assert.equal(saved.location, detail.location);
    assert.equal(saved.latestPhotoUrl, detail.latestPhotoUrl);
    assert.deepEqual(saved.history, detail.history);
    const updateDetails = (fields) => fetch(detailUrl + "/details", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: saved.name, room: saved.location, ...fields }),
    });
    assert.equal((await updateDetails({ species: "x".repeat(121) })).status, 400);
    assert.equal((await (await updateDetails({ description: "An older client can still edit." })).json()).species, saved.species);
    assert.equal((await (await updateDetails({ species: " " })).json()).species ?? null, null);
    assert.equal((await readDetail()).species ?? null, null);
  }
  await cmd("Target.closeTarget", { targetId });
}
try {
  const proposalProbe = await post({}, new URL(api.href + "/identify"));
  assert.equal(proposalProbe.status, 200, await proposalProbe.clone().text());
  assert.deepEqual((await proposalProbe.json()).candidates.map(candidate => candidate.name),
    ["Monstera deliciosa", "Monstera adansonii", "Philodendron"]);
  await run(false);
  await run(true);
  assert.equal((await list()).length, initialCount + 2);

  let requestId = randomUUID();
  const fields = { requestId, name: "Repeated fixture intake", species: "Test species" };
  const concurrent = await Promise.all([post(fields), post(fields)]);
  assert(concurrent.every((r) => r.status === 201));
  const [a, b] = await Promise.all(concurrent.map((r) => r.json()));
  assert.equal(a.id, b.id);
  assert.equal((await post({ ...fields, species: "Different species" })).status, 400);
  assert.equal((await list()).length, initialCount + 3);

  const update = new URL(api.href + "/" + a.id + "/updates");
  const accepted = await post({ requestId: randomUUID(), note: "Second fixture observation" }, update);
  assert.equal(accepted.status, 202);
  const detail = await ready(async () => {
    const body = await fetch(api.href + "/" + a.id).then((r) => r.json());
    return body.history[0]?.note === "Second fixture observation" && body;
  }, "update is published without changing confirmed species");
  assert.equal(detail.species, "Test species");
  assert.equal(detail.history[0].suggestionKind, "SOIL");
  console.log("PASS ranked photo suggestions, retry with two views and clues, no-match guidance, manual correction, original media/history, replay safety, and care suggestion");
} finally {
  clearTimeout(timeout);
  ch.kill("SIGTERM");
  if (ch.exitCode === null && ch.signalCode === null)
    await new Promise((done) => ch.once("exit", done));
  await rm(temp, { recursive: true, force: true });
}
