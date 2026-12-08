/** Integration check for the isolated demo only. This records two synthetic observations. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

const origin = new URL(process.env.FIELD_NOTES_TEST_URL ?? "http://127.0.0.1:23000");
assert.equal(process.env.PLANTED_E2E_CONFIRM_SYNTHETIC, "yes", "Only enabled for demo data");
assert.equal(origin.protocol, "http:");
assert.ok(["23000", "23001", "23002"].includes(origin.port));
assert.match(origin.hostname, /^(127\.0\.0\.1|192\.168\.)/);

async function req(path, init) {
  const response = await fetch(new URL("/api/field-notes" + path, origin), init);
  const text = await response.text();
  assert.ok(response.ok, `${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const plants = await req("/plants");
assert.equal(plants.find((p) => p.id === 1)?.name, "Window fern");
assert.equal(plants.find((p) => p.id === 2)?.name, "Kitchen pothos");
const path = "/plants/1";
const initial = await req(path);
const before = await req("/reminders");
function reminderRows(list) {
  assert.ok(Array.isArray(list.reminders), "Reminder list contract changed");
  return list.reminders;
}
async function submit() {
  const reqId = randomUUID();
  const note = "Fixture check " + reqId;
  const data = new FormData();
  data.set("requestId", reqId);
  data.set("note", note);
  await req(path + "/updates", { method: "POST", body: data });
  for (let attempt = 0; attempt < 45; attempt++) {
    const detail = await req(path);
    const entries = detail.history.filter((entry) => entry.note === note);
    if (entries.length) {
      assert.equal(entries.length, 1);
      assert.equal(entries[0].suggestionId, reqId);
      assert.ok(entries[0].suggestion && isKnownSuggestionKind(entries[0]));
      return entries[0];
    }
    await wait(500);
  }
  assert.fail("Synthetic update did not save");
}
function isKnownSuggestionKind(entry) {
  return ["SOIL", "LIGHT", "GENERAL"].includes(entry.suggestionKind);
}
const a = await submit();
const b = await submit();
const first = path + "/suggestions/" + a.suggestionId;
const second = path + "/suggestions/" + b.suggestionId;
await req(first, { method: "DELETE" });
assert.equal(reminderRows(await req("/reminders")).length, reminderRows(before).length);
await req(second + "/remind", { method: "POST" });
await req(second + "/remind", { method: "POST" });
const scheduled = reminderRows(await req("/reminders"));
assert.equal(scheduled.length, reminderRows(before).length + 1);
const scheduledCheck = scheduled.find((entry) => entry.id === b.suggestionId);
assert.equal(scheduledCheck?.plantId, 1);
assert.equal(scheduledCheck?.kind, "CHECK");
let detail = await req(path);
assert.equal(detail.history.find((entry) => entry.id === a.id).suggestion ?? null, null);
assert.equal(detail.history.find((entry) => entry.id === b.id)?.suggestionAction, "SCHEDULED");
await req(second, { method: "DELETE" });
detail = await req(path);
assert.equal(detail.history.find((entry) => entry.id === b.id).suggestion ?? null, null);
assert.equal(reminderRows(await req("/reminders")).length, reminderRows(before).length + 1);
assert.deepEqual(detail.watering, initial.watering);
assert.equal(detail.history.filter((entry) => entry.id === a.id || entry.id === b.id).length, 2);
console.log("Suggestions: dismiss retains both history rows; scheduling twice creates one check and no watering.");

const logId = randomUUID();
const fertilizePath = "/reminders/plants/1/log";
for (let i = 0; i < 2; i++) {
  const op = await req(fertilizePath, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: logId, kind: "FERTILIZE" }) });
  assert.equal(op.operationId, logId);
}
detail = await req(path);
const correction = detail.careCorrections.find(item => item.operationId === logId);
assert.equal(correction?.legacyWater, false);
assert.equal(detail.history.filter(entry => entry.id === correction?.entryId && entry.note === "Fertilized").length, 1);
await req("/reminders/operations/" + logId + "/undo", { method: "POST" });
detail = await req(path);
assert.ok(!detail.history.some(entry => entry.id === correction.entryId));
assert.ok(!detail.careCorrections.some(entry => entry.operationId === logId));
assert.deepEqual(detail.watering, initial.watering);
console.log("Journal correction: fertilizer logs once, the correction survives a reload, and Undo does not touch watering.");
