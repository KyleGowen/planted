/** Real Chromium checks. Writes only to check-field-care-reminders.py's disposable database. */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

const url = new URL(process.env.FIELD_REMINDER_TEST_URL ?? "http://127.0.0.1:23153");
if (process.env.PLANTED_E2E_CONFIRM_SYNTHETIC !== "yes" ||
    url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.port === "23000") {
  throw Error("Use only the disposable loopback fixture started by check-field-care-reminders.py.");
}
const api = new URL("/api/field-notes/reminders", url);
async function snapshot() {
  const res = await fetch(api);
  assert.equal(res.status, 200);
  return res.json();
}
assert((await snapshot()).plants.some(p => p.name === "Gate fern"), "Cannot write to a non-gate fixture.");

const wait = (ms) => new Promise(resolve => setTimeout(resolve,ms));
const profile = await mkdtemp(join(tmpdir(),"field-care-chromium-"));
const chrome = spawn(process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless", "--remote-debugging-pipe", "--disable-background-networking",
  "--disable-extensions", "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + profile, "about:blank",
], { stdio: ["ignore","ignore","ignore","pipe","pipe"] });
let sequence = 0, buffer = "";
const pending = new Map();
chrome.stdio[4].setEncoding("utf8").on("data", chunk => {
  buffer += chunk;
  while (buffer.includes("\0")) {
    const i = buffer.indexOf("\0");
    const message = JSON.parse(buffer.slice(0,i));
    buffer = buffer.slice(i+1);
    if (message.id && pending.has(message.id)) {
      const [resolve,reject] = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(Error(message.error.message));
      else resolve(message.result);
    }
  }
});
chrome.on("exit",() => {
  for (const [,reject] of pending.values()) reject(Error("Chromium exited."));
  pending.clear();
});
const speak = (method,params={},sessionId) => new Promise((resolve,reject) => {
  const id = ++sequence;
  pending.set(id,[resolve,reject]);
  chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+"\0");
});

async function check(width,height,mobile) {
  const { targetId } = await speak("Target.createTarget",{url:"about:blank"});
  const { sessionId } = await speak("Target.attachToTarget",{targetId,flatten:true});
  const s = (method,params={}) => speak(method,params,sessionId);
  await s("Page.enable");
  await s("Runtime.enable");
  await s("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile});
  async function js(expression) {
    const res = await s("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
    if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return res.result.value;
  }
  async function until(expression, timeout=15_000) {
    const end = Date.now()+timeout;
    do { if (await js(expression)) return; await wait(100); } while (Date.now()<end);
    throw Error(width + "px timed out: " + expression + "\n"+await js("document.body.innerText"));
  }
  function button(label) {
    return `[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(label)} && e.getClientRects().length)`;
  }
  function card(id) {
    return `document.querySelector('[data-reminder-id="${id}"]')`;
  }

  await s("Page.navigate",{url:new URL("/field-notes",url).href});
  const nav = mobile ? ".fn-gallery-mobile" : ".fn-sidebar";
  const menu = `document.querySelector('${nav} a[href="/field-notes/reminders"]')`;
  await until(menu+"?.getClientRects().length > 0", 50_000);
  await js(menu+".click()");
  await until("document.querySelector('h1')?.textContent==='Care reminders' && !!document.querySelector('[data-group=PAST_DUE]')");
  assert.equal(await js(menu+".getAttribute('aria-current')"),"page");
  assert.equal(await js("document.documentElement.scrollWidth <= innerWidth+1"),true);
  const before = (await snapshot()).reminders;
  const ongoing = before.filter(r => r.group !== "PAST_DUE");
  assert(ongoing.some(r=>r.group==="TODAY") && ongoing.some(r=>r.group==="COMING_UP"));
  await js(button("Clear all overdue")+".click()");
  await until("!document.querySelector('[data-group=PAST_DUE]') && !("+button("Clear all overdue")+") && !!("+button("Undo")+")");
  const after = (await snapshot()).reminders;
  for (const same of ongoing) assert.deepEqual(after.find(r=>r.id===same.id),same);
  await js(button("Undo")+".click()");
  await until("!!document.querySelector('[data-group=PAST_DUE]')");

  await js("document.querySelector('button[aria-label=\"Add reminder\"]').click()");
  await until("!!document.querySelector('dialog[open]')");
  const count = (await snapshot()).reminders.length;
  await js("document.querySelector('dialog[open] form button[type=submit]').click()");
  await until("!document.querySelector('dialog[open]') && !!"+button("Clear all overdue"));
  assert.equal((await snapshot()).reminders.length,count+1);

  const jade = (await snapshot()).plants.find(p=>p.name==="Gate jade");
  const existing = (await snapshot()).reminders;
  const soil = existing.find(r=>r.plantId===jade.id && r.kind==="CHECK" && r.group==="PAST_DUE");
  assert(soil);
  await js(card(soil.id)+".querySelector('button[title=\"Snooze one day\"]').click()");
  await until(card(soil.id)+"?.closest('[data-group]')?.dataset.group==='COMING_UP'");
  const wateredBefore = existing.filter(r=>r.kind==="WATER").length;
  const state = await fetch(new URL("/api/field-notes/plants/"+jade.id,url)).then(r=>r.json());
  assert(!state.history.some(h=>h.note==="Soil checked"));
  await js(card(soil.id)+".querySelector('button').click()");
  await until("!"+card(soil.id)+" && !!("+button("Undo")+")");
  const later = await fetch(new URL("/api/field-notes/plants/"+jade.id,url)).then(r=>r.json());
  assert(later.history.some(h=>h.note==="Soil checked"));
  assert(!later.history.some(h=>h.note==="Watered"));
  assert.equal((await snapshot()).reminders.filter(r=>r.kind==="WATER").length,wateredBefore);
  await js(button("Undo")+".click()");
  await until("!!"+card(soil.id));
  await speak("Target.closeTarget",{targetId});
  // Undoing the factual check restores the immediately prior snoozed occurrence.
  const afterUndo = (await snapshot()).reminders.find(r=>r.id===soil.id);
  assert(afterUndo.snoozed);
  console.log(`${width}×${height}: native dialog, active Reminders link, clear/Undo and no future changes, snooze, Log check (not watering) PASS`);
}

const idle = setTimeout(() => chrome.kill("SIGTERM"),140_000);
try {
  await check(1440,900,false);
  await check(390,844,true);
} finally {
  clearTimeout(idle);
  chrome.kill("SIGTERM");
  await wait(380);
  await rm(profile,{recursive:true,force:true,maxRetries:3, retryDelay:150});
}
