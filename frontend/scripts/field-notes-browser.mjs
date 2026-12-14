/** Real, headless Chromium smoke test. Never run against the household library. */
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

if (process.env.PLANTED_E2E_CONFIRM_SYNTHETIC !== "yes")
  throw Error(
    "Set PLANTED_E2E_CONFIRM_SYNTHETIC=yes for the isolated synthetic fixture only.",
  );
const origin = new URL(
  process.env.FIELD_NOTES_TEST_URL ?? "http://127.0.0.1:23000",
);
if (
  origin.protocol !== "http:" ||
  !["23000", "23001", "23002"].includes(origin.port) ||
  !/^(127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
    origin.hostname,
  )
)
  throw Error("Use a local synthetic preview on port 23000, 23001 or 23002.");
const list = await fetch(new URL("/api/field-notes/plants", origin)).then((r) =>
  r.json(),
);
assert.equal(list.find((p) => p.id === 1)?.name, "Window fern");
assert.equal(list.find((p) => p.id === 2)?.name, "Kitchen pothos");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = await mkdtemp(join(tmpdir(), "planted-synthetic-chrome-"));
const ch = spawn(
  process.env.CHROME_BIN ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    "--headless",
    "--remote-debugging-pipe",
    "--disable-extensions",
    "--disable-background-networking",
    "--no-first-run",
    "--no-default-browser-check",
    "--user-data-dir=" + profile,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);
let seq = 0,
  buffer = "";
const pending = new Map();
const timer = setTimeout(() => {
  ch.kill("SIGTERM");
  process.exitCode = 1;
}, 160_000);
ch.stdio[4].setEncoding("utf8").on("data", (s) => {
  buffer += s;
  while (buffer.includes("\0")) {
    const i = buffer.indexOf("\0"),
      m = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    if (m.id && pending.has(m.id)) {
      const [res, rej] = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) rej(Error(m.error.message));
      else res(m.result);
    }
  }
});
ch.on("exit", () => {
  for (const [, rej] of pending.values()) rej(Error("Chrome exited."));
  pending.clear();
});
function cmd(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, [resolve, reject]);
    ch.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}
const shotDir = process.env.FIELD_NOTES_SCREENSHOTS;
if (shotDir) await mkdir(shotDir, { recursive: true });
async function test(mode, id, plant, width, height) {
  const { targetId } = await cmd("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cmd("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const c = (m, p) => cmd(m, p, sessionId);
  await c("Page.enable");
  await c("Runtime.enable");
  await c("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: mode === "phone",
  });
  if (mode === "phone")
    await c("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
  async function js(expression) {
    const v = await c("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (v.exceptionDetails)
      throw Error(
        v.exceptionDetails.exception?.description ?? v.exceptionDetails.text,
      );
    return v.result.value;
  }
  async function until(expr, timeout = 15000) {
    const end = Date.now() + timeout;
    let seen;
    while (Date.now() < end) {
      try {
        seen = await js(expr);
        if (seen) return seen;
      } catch {}
      await wait(110);
    }
    throw Error(
      mode +
        " timed out: " +
        expr +
        " in " +
        (await js("document.body.innerText")).slice(-900),
    );
  }
  async function shot(name) {
    if (shotDir) {
      const { data } = await c("Page.captureScreenshot", { format: "png" });
      await writeFile(
        join(shotDir, mode + "-" + name + ".png"),
        Buffer.from(data, "base64"),
      );
    }
  }
  if (process.env.FIELD_NOTES_DETAILS_ONLY === "yes") {
    const path = "/api/field-notes/plants/" + id;
    const before = await fetch(new URL(path, origin)).then(r => r.json());
    const open = () => js(`document.querySelector('.fn-plant-details button').click()`);
    const fill = (name, room, description) => js(`(() => {
      const set = (selector, text, proto) => {
        const input = document.querySelector(selector);
        Object.getOwnPropertyDescriptor(proto, "value").set.call(input, text);
        input.dispatchEvent(new Event("input", {bubbles:true}));
      };
      set("#fn-plant-name", ${JSON.stringify(name)}, HTMLInputElement.prototype);
      set("#fn-plant-room", ${JSON.stringify(room)}, HTMLInputElement.prototype);
      set("#fn-plant-description", ${JSON.stringify(description)}, HTMLTextAreaElement.prototype);
    })()`);
    await c("Page.navigate", { url: new URL("/field-notes/" + id, origin).href });
    await until("!!document.querySelector('.fn-plant-details button')");
    assert.equal(await js("document.querySelector('h1').textContent"), plant);
    await open();
    await fill("Not saved", "Not saved", "Not saved");
    await js("document.querySelector('.fn-details-form .fn-actions button[type=button]').click()");
    assert.equal(await js("document.querySelector('.fn-details-form') === null"), true);
    await open();
    assert.equal(await js("document.querySelector('#fn-plant-name').value"), plant);
    const updated = { name: plant + " renamed", room: "Reading nook", description: "Owner description\nSecond line." };
    await fill(updated.name, updated.room, updated.description);
    assert.equal(await js("document.documentElement.scrollWidth <= innerWidth+1"), true);
    await js("document.querySelector('.fn-details-form button[type=submit]').click()");
    await until(`document.querySelector('h1').textContent === ${JSON.stringify(updated.name)}`);
    assert.equal(await js("document.querySelector('.fn-plant-description').textContent"), updated.description);
    const beforeReload = await js("performance.timeOrigin");
    await c("Page.reload");
    await until(`performance.timeOrigin !== ${beforeReload} && document.querySelector('h1')?.textContent === ${JSON.stringify(updated.name)}`);
    const after = await fetch(new URL(path, origin)).then(r => r.json());
    assert.deepEqual([after.name, after.location, after.description], [updated.name, updated.room, updated.description]);
    for (const key of ["species","photos","history"]) assert.deepEqual(after[key], before[key]);
    const cards = await fetch(new URL("/api/field-notes/plants", origin)).then(r => r.json());
    assert.equal(cards.find(card => card.id === id).location, updated.room);
    await open();
    await fill(updated.name, "", "");
    await js("document.querySelector('.fn-details-form button[type=submit]').click()");
    await until("!document.querySelector('.fn-details-form') && !document.querySelector('.fn-plant-description')");
    const cleared = await fetch(new URL(path, origin)).then(r => r.json());
    assert.deepEqual([cleared.location ?? null, cleared.description ?? null], [null, null]);
    await cmd("Target.closeTarget", { targetId });
    console.log(`${mode}: plant details save, cancel, clear, reload, and care history preservation PASS`);
    return;
  }
  const target = new URL("/field-notes", origin).href;
  await c("Page.navigate", { url: target });
  await until(
    `document.querySelector('[aria-label="Open journal for ${plant}"] img')?.naturalWidth > 0`,
    45000,
  );
  assert.equal(
    await js("document.documentElement.scrollWidth <= innerWidth+1"),
    true,
  );
  assert.equal(
    await js(`(() => {
      const sidebar = document.querySelector('.fn-sidebar-pane nav');
      const masthead = document.querySelector('.fn-mobile-brand');
      const nav = document.querySelector('.fn-gallery-mobile');
      const mobile = ${mode === "phone"};
      const frame = (mobile ? masthead : sidebar).querySelector('a[aria-label="Frame mode"]');
      const reminders = (mobile ? nav : sidebar).querySelector('a[aria-label="Reminders"]');
      const visibleLinks = (selector) => [...document.querySelectorAll(selector)].filter(a => a.getClientRects().length);
      const addLinks = visibleLinks('a[href="/field-notes/add"]');
      const r = frame?.getBoundingClientRect();
      if (visibleLinks('a[href="/field-notes/frame"]').length !== 1 ||
          frame?.getAttribute("href") !== "/field-notes/frame" ||
          reminders?.getAttribute("href") !== "/field-notes/reminders" ||
          addLinks.length !== 1 || addLinks[0].textContent.trim() !== "Add plant" ||
          !r || r.width <= 0 || r.height < 44 || r.left < 0 || r.right > innerWidth) return false;
      if (!mobile) return frame.textContent.trim() === 'Frame mode' && !!addLinks[0].closest('.fn-gallery-heading');
      const gallery = nav.querySelector('a[aria-current="page"]');
      const label = masthead.querySelector('span').getBoundingClientRect();
      const icon = frame.querySelector('svg')?.getBoundingClientRect();
      return gallery?.textContent.trim() === 'Gallery' && nav.children.length === 3 &&
        nav.lastElementChild === addLinks[0] &&
        frame.textContent.trim() === "" && icon?.width === 17 &&
        r.width >= 44 && r.left >= label.right &&
        Math.abs((r.top + r.height / 2) - (label.top + label.height / 2)) <= 1 &&
        !document.querySelector('.fn-mobile-update') &&
        Math.abs(nav.closest('.fn-mobile-dock').getBoundingClientRect().bottom - innerHeight) <= 1;
    })()`),
    true,
  );
  if (mode === "phone") {
    await js("document.querySelector('.fn-mobile-frame').click()");
    await until(`location.pathname === "/field-notes/frame" && !!document.querySelector('main[aria-label="Window Light frame mode"]')`);
    await js(`document.querySelector('a[aria-label="Exit Frame Mode"]').click()`);
    await until('location.pathname === "/field-notes" && !!document.querySelector(".fn-mobile-frame")');
    await js(`document.querySelector('.fn-gallery-mobile a[href="/field-notes/add"]').click()`);
    await until('location.pathname === "/field-notes/add" && document.querySelector("h1")?.textContent === "Add a plant"');
    await js('document.querySelector(".fn-intake-back").click()');
    await until('location.pathname === "/field-notes" && !!document.querySelector(".fn-card:last-child")');
    await js("window.scrollTo(0, document.body.scrollHeight)");
    await until("document.querySelector('.fn-card:last-child').getBoundingClientRect().bottom < document.querySelector('.fn-gallery-mobile').getBoundingClientRect().top");
    await js("window.scrollTo(0, 0)");
  }
  console.log(`${mode} ${width}×${height}: Frame Mode and Add plant placement and navigation PASS`);
  assert.equal(await js(`(() => {
    const arrow = document.querySelector(".fn-journal-arrow");
    const style = getComputedStyle(arrow);
    const inheritedInk = getComputedStyle(arrow.closest(".fn-caption")).color;
    const rect = arrow.getBoundingClientRect();
    const link = arrow.closest("a");
    return rect.width === 19 && rect.height === 19 &&
      style.backgroundColor === "rgba(0, 0, 0, 0)" && style.color === inheritedInk &&
      style.borderTopLeftRadius === "0px" &&
      arrow.getAttribute("aria-hidden") === "true" && link.getAttribute("aria-label").startsWith("Open journal for ") &&
      !link.contains(arrow.closest(".fn-card").querySelector(".fn-water button"));
  })()`), true);
  console.log(`${mode} ${width}×${height}: original journal ink, no badge, existing link PASS`);
  assert.equal(await js(`(() => {
    const root = document.querySelector(".fn-room-control");
    const select = root.querySelector("select");
    const mark = root.querySelector(".fn-room-chevron");
    if (${mode === "phone"}) {
      return getComputedStyle(root).display === "contents" && getComputedStyle(select).appearance === "auto" &&
        mark.getClientRects().length === 0;
    }
    const s = select.getBoundingClientRect();
    const m = mark.getBoundingClientRect();
    const style = getComputedStyle(select);
    const size = root.querySelector(".fn-room-size");
    const original = size.textContent;
    size.textContent = "An Extra Long Room Name for Checking Narrow Select Layout";
    const long = select.getBoundingClientRect();
    size.textContent = original;
    return s.right - m.right >= 11 && s.right - m.right <= 13 && style.appearance === "none" &&
      parseInt(style.paddingInlineEnd, 10) > s.right - m.left &&
      style.textOverflow === "ellipsis" && long.width >= s.width && long.width <= 220 &&
      document.elementFromPoint(m.x + m.width / 2, m.y + m.height / 2) === select &&
      mark.getAttribute("aria-hidden") === "true";
  })()`), true);
  console.log(`${mode} ${width}×${height}: Room chevron placement, native input and long-label cap PASS`);
  await shot("gallery");
  if (process.env.FIELD_NOTES_DISMISS_ONLY === "yes") {
    // Only dismiss a fresh synthetic job opened by this test, never a pre-existing demo draft.
    const requestId = randomUUID();
    const base = new URL("/api/field-notes/plants/" + id, origin);
    const body = new FormData();
    body.append("requestId", requestId);
    body.append("note", "[fixture:offline]");
    const response = await fetch(base + "/updates", { method: "POST", body });
    assert.equal(response.status, 202);
    const row = `.fn-job[data-job-id="${requestId}"]`;
    await js(`document.querySelector('[aria-label="Open journal for ${plant}"]').click()`);
    await until(`document.querySelector(${JSON.stringify(row)})?.innerText.includes("Update not saved")`, 25000);
    assert.equal(await js(`(() => {
      const row = document.querySelector(${JSON.stringify(row)});
      const x = row.querySelector('button[aria-label="Dismiss failed update"]');
      const r = x.getBoundingClientRect();
      const card = row.getBoundingClientRect();
      return r.width >= 44 && r.height >= 44 && Math.abs(card.right-r.right) < 22 &&
        Math.abs(card.top + card.height / 2 - r.top - r.height / 2) <= 1 &&
        ![...document.querySelectorAll(".fn-job")].filter(job=>job.innerText.includes("Update pending")).some(job=>job.querySelector(".fn-dismiss-job"));
    })()`), true);
    await js(`(() => {
      const realFetch = window.fetch;
      window.fixtureDismissCalls = 0;
      window.fetch = async (url, options) => {
        if (typeof url === "string" && url.endsWith("/${requestId}")) {
          window.fixtureDismissCalls++;
          if (window.fixtureDismissCalls === 1) {
            await new Promise(r=>setTimeout(r,250));
            return new Response(null,{status:503});
          }
          await new Promise(r=>setTimeout(r,250));
        }
        return realFetch(url,options);
      }
    })()`);
    const choose = `document.querySelector(${JSON.stringify(row)}).querySelector(".fn-dismiss-job").click()`;
    await js(choose);
    await until(`[...document.querySelector(${JSON.stringify(row)}).querySelectorAll("button")].every(b=>b.disabled)`);
    await until("document.querySelector('.fn-journal [role=alert]')?.textContent.includes('Could not dismiss')");
    assert.equal(await js(`document.querySelector(${JSON.stringify(row)}).querySelector(".fn-dismiss-job").disabled`), false);
    await js(choose);
    await until(`!document.querySelector(${JSON.stringify(row)})`);
    assert.equal(await js("window.fixtureDismissCalls"), 2);
    await c("Page.reload");
    await until("!!document.querySelector('.fn-journal') && document.querySelector('h1')?.textContent !== 'Plant gallery'");
    assert.equal(await js(`!!document.querySelector(${JSON.stringify(row)})`), false);
    const journal = await fetch(base).then(r=>r.json());
    assert(!journal.updates.some(item=>item.id===requestId));
    assert(!journal.history.some(item=>item.note==="[fixture:offline]"));
    await cmd("Target.closeTarget", { targetId });
    console.log(`${mode} ${width}×${height}: failed draft, accessible X, request-error recovery and no resurrection after real API dismissal PASS`);
    return;
  }
  const tabSlots = () => js(`Array.from(document.querySelector('.fn-gallery-mobile').children).map((e) => {const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})`);
  const gallerySlots = mode === "phone" ? await tabSlots() : null;
  const tabColors = (selector) => js(`(() => {
    const tab = document.querySelector(${JSON.stringify(selector)});
    const style = getComputedStyle(tab);
    return [style.backgroundColor, style.color, getComputedStyle(tab.querySelector('svg') ?? tab).color];
  })()`);
  const selectedPalette = mode === "phone" ? await tabColors(".fn-gallery-mobile a") : null;
  if (process.env.FIELD_NOTES_FOCUS_ONLY === "yes" || process.env.FIELD_NOTES_SIDEBAR_ONLY === "yes") {
    const key = async (key, code) => {
      for (const type of ["rawKeyDown", "keyUp"])
        await c("Input.dispatchKeyEvent", {
          type,
          key,
          code: key,
          windowsVirtualKeyCode: code,
          nativeVirtualKeyCode: code,
        });
    };
    if (mode === "desktop") {
      const sidebar = "document.querySelector('.fn-sidebar-toggle')";
      const activateToggle = async () => {
        const pressed = { key: " ", code: "Space", windowsVirtualKeyCode: 32 };
        await c("Input.dispatchKeyEvent", { ...pressed, type: "keyDown", text: " " });
        await c("Input.dispatchKeyEvent", { ...pressed, type: "keyUp" });
      };
      for (let n = 0; n < 4 && !(await js("document.activeElement?.matches('.fn-sidebar-toggle')")); n++) {
        await key("Tab", 9);
      }
      assert.equal(await js("document.activeElement?.getAttribute('aria-label')"), "Hide sidebar");
      assert.deepEqual(await js("(() => { const s=getComputedStyle(document.activeElement.querySelector('.fn-sidebar-handle')); return [s.outlineColor,s.outlineStyle,s.outlineWidth]; })()"), ["rgb(69, 105, 82)","solid","2px"]);
      const handleOffset = await js(`(() => {
        const heading = document.querySelector(".fn-sidebar-pane .fn-brand").getBoundingClientRect();
        const row = document.querySelector(".fn-sidebar-pane .fn-all").getBoundingClientRect();
        return (heading.bottom + row.top) / 2 - document.querySelector(".fn-sidebar").getBoundingClientRect().top;
      })()`);
      const checkTogglePlacement = async () => {
        const [dx, dy, width, height, hit] = await js(`(() => {
          const button = document.querySelector(".fn-sidebar-toggle");
          const handle = button.querySelector(".fn-sidebar-handle").getBoundingClientRect();
          const sidebar = document.querySelector(".fn-sidebar").getBoundingClientRect();
          return [handle.x + handle.width / 2 - sidebar.right,
            handle.y + handle.height / 2 - (sidebar.y + ${handleOffset}),
            handle.width, handle.height,
            button.contains(document.elementFromPoint(sidebar.right + 6, handle.y + handle.height / 2))];
        })()`);
        assert(Math.abs(dx) <= 1 && Math.abs(dy) <= 1, "Center the handle on the divider between the heading and the Plant gallery row");
        assert.deepEqual([width, height, hit], [20, 36, true]);
      };
      await checkTogglePlacement();
      const galleryExpanded = await js("document.querySelector('.fn-grid').getBoundingClientRect().width");
      await activateToggle();
      await until("document.querySelector('.fn-sidebar-toggle')?.getAttribute('aria-expanded')==='false'");
      assert.equal(await js("document.activeElement?.getAttribute('aria-label')"), "Show sidebar");
      await checkTogglePlacement();
      assert.equal(await js("document.querySelector('#fn-sidebar-pane').getClientRects().length"), 0);
      assert.equal(await js("getComputedStyle(document.querySelector('.fn-sidebar')).position"), "sticky");
      assert.equal(await js("document.querySelector('.fn-sidebar').getBoundingClientRect().width"), 48);
      assert((await js("document.querySelector('.fn-grid').getBoundingClientRect().width")) > galleryExpanded + 160);
      assert.equal(await js("document.documentElement.scrollWidth <= innerWidth + 1"), true);
      await key("Tab", 9);
      assert.equal(await js("document.activeElement?.getAttribute('href')"), "/field-notes/add");
      await key("Tab", 9);
      assert.equal(await js("document.activeElement?.type"), "search");
      // Navigate without reopening: the layout provider must keep the rail collapsed.
      await js(`document.querySelector('[aria-label="Open journal for ${plant}"]').click()`);
      await until(`document.querySelector('h1')?.textContent===${JSON.stringify(plant)} && !!document.querySelector('#fn-note')`);
      assert.equal(await js("document.querySelector('.fn-sidebar-toggle').getAttribute('aria-expanded')"), "false");
      const journalCollapsed = await js("document.querySelector('.fn-detail-grid').getBoundingClientRect().width");
      await js(sidebar + ".focus()");
      await activateToggle();
      await until("document.querySelector('.fn-sidebar-toggle')?.getAttribute('aria-expanded')==='true'");
      assert.equal(await js("document.activeElement?.getAttribute('aria-label')"), "Hide sidebar");
      await checkTogglePlacement();
      assert.equal(await js("document.querySelector('.fn-sidebar-pane [aria-current=page]')?.getAttribute('href')"), "/field-notes/" + id);
      assert((await js("document.querySelector('.fn-detail-grid').getBoundingClientRect().width")) < journalCollapsed - 160);
      assert.equal(await js("document.documentElement.scrollWidth <= innerWidth + 1"), true);
      await js("document.querySelector('.fn-detail-nav > a.fn-back').click()");
      await until("document.querySelector('h1')?.textContent==='Plant gallery' && !!document.querySelector('.fn-search input')");
      assert.equal(await js("document.querySelector('.fn-sidebar-toggle').getAttribute('aria-expanded')"), "true");
      console.log("desktop: keyboard collapse, sticky rail, actual gallery/journal width growth, selected plant, and reversible focus PASS");
    } else {
      assert.equal(await js("document.querySelector('.fn-sidebar-toggle').getClientRects().length"), 0);
      assert.equal(await js("document.querySelector('.fn-mobile-brand').getClientRects().length"), 1);
    }
    if (process.env.FIELD_NOTES_SIDEBAR_ONLY === "yes") {
      await cmd("Target.closeTarget", { targetId });
      return;
    }
    for (
      let tabs = 0;
      tabs < 9 && !(await js("document.activeElement?.type==='search'"));
      tabs++
    ) await key("Tab", 9);
    assert.equal(await js("document.activeElement?.type"), "search");
    const styles = (element) =>
      js(`(() => {const s=getComputedStyle(${element});return [s.outlineColor,s.outlineStyle,s.outlineWidth,s.backgroundColor];})()`);
    const active = ["rgb(69, 105, 82)", "solid", "2px", "rgb(238, 243, 233)"];
    assert.deepEqual(await styles("document.querySelector('.fn-search')"), active);
    assert.equal((await styles("document.activeElement"))[1], "none");
    await c("Input.insertText", { text: "Pothos" });
    await until("document.querySelector('.fn-grid').innerText.includes('Kitchen pothos') && !document.querySelector('.fn-grid').innerText.includes('Window fern')");
    await key("Backspace", 8);
    for (let i = 0; i < 5; i++) await key("Backspace", 8);
    await until("document.querySelector('.fn-grid').innerText.includes('Window fern')");
    await key("Tab", 9);
    assert.equal(await js("document.activeElement?.tagName"), "SELECT");
    assert.deepEqual(await styles("document.activeElement"), active);
    assert.notDeepEqual(await styles("document.querySelector('.fn-search')"), active);
    // The native dropdown popup is platform-owned and cannot be depended on in headless mode.
    // Keep the keyboard focus above; exercise the same change event a room selection emits.
    await js(`(() => {
      const select = document.activeElement;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, "East window");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await until(
      "document.activeElement.value === 'East window' && document.querySelector('.fn-grid').innerText.includes('Window fern') && !document.querySelector('.fn-grid').innerText.includes('Kitchen pothos')",
    );
    // Drive both indicator states without changing the shared preview or its reminder dates.
    await js(`(() => {
      window.fixtureCareDue = true;
      window.realCareFetch = window.fetch;
      window.fetch = async (url, init) => {
        const response = await window.realCareFetch(url, init);
        if (typeof url !== "string" || !url.startsWith("/api/field-notes/plants/") ||
            url.split("/").length !== 5 || (init?.method && init.method !== "GET") || !response.ok) return response;
        const actual = await response.json();
        if (typeof actual.careReminderDue !== "boolean") throw Error("API reminder cue must be a boolean");
        return new Response(JSON.stringify({ ...actual, careReminderDue: window.fixtureCareDue }), { status: 200 });
      };
    })()`);
    const openPlant = "document.querySelector('.fn-grid a').click()";
    const backSelector = mode === "phone" ? ".fn-gallery-mobile a" : ".fn-sidebar .fn-all";
    const backToGallery = `document.querySelector(${JSON.stringify(backSelector)}).click()`;
    await js(openPlant);
    await until("!!document.querySelector('#fn-note') && document.querySelector('.fn-care-cue .fn-sr')?.textContent.trim()==='Care reminder due'");
    assert.equal(await js(`(() => {
      const leaf = document.querySelector(".fn-care-cue svg");
      const dot = document.querySelector(".fn-care-cue-dot");
      const rect = dot?.getBoundingClientRect();
      return leaf?.getAttribute("aria-hidden") === "true" &&
        dot?.getAttribute("aria-hidden") === "true" && rect.width === 5 && rect.height === 5 &&
        rect.right + 4 === leaf.getBoundingClientRect().left &&
        rect.top + rect.height / 2 === leaf.getBoundingClientRect().top + 8;
    })()`), true);
    // Return to same plant with mocked response toggled; refetchOnMount exercises both states.
    await js(backToGallery);
    await until("document.querySelector('h1')?.textContent==='Plant gallery' && !!document.querySelector('.fn-grid a')");
    await js("window.fixtureCareDue = false");
    await js(openPlant);
    await until("document.querySelector('.fn-care-cue .fn-sr')?.textContent.trim()==='No care reminders due'");
    assert.equal(await js("!!document.querySelector('.fn-care-cue svg') && !document.querySelector('.fn-care-cue-dot')"), true);
    await js("window.fetch=window.realCareFetch");
    console.log(`${mode} ${width}×${height}: leaf stays visible, due dot and screen-reader wording toggle PASS`);
    if (mode === "phone") {
      await until(`(() => {
        const action = document.querySelector('.fn-mobile-update');
        const nav = document.querySelector('.fn-gallery-mobile');
        const a = action?.getBoundingClientRect();
        return !!a && a.height >= 44 && nav.children.length === 3 && nav.children[2] === action &&
          nav.children[0].textContent.trim() === 'Gallery' &&
          nav.children[1].getAttribute('aria-label') === 'Reminders' &&
          !nav.querySelector('[aria-label="Frame mode"]') &&
          document.querySelector('.fn-detail-nav').getClientRects().length === 0;
      })()`);
      assert.deepEqual(await tabSlots(), gallerySlots);
      assert.deepEqual(await tabColors(".fn-mobile-update"), await tabColors(".fn-gallery-mobile a"));
      assert.notDeepEqual(await tabColors(".fn-mobile-update"), selectedPalette);
      assert.equal(await js(`(() => {
        const update = document.querySelector('.fn-mobile-update');
        const icon = update.querySelector('svg');
        const gallery = document.querySelector('.fn-gallery-mobile > a svg');
        return update.textContent.trim() === "Add update" && icon.classList.contains("lucide-notebook-pen") &&
          icon.getAttribute("aria-hidden") === "true" &&
          ["width", "height", "stroke", "stroke-width"].every(a => icon.getAttribute(a) === gallery.getAttribute(a));
      })()`), true);
      await c("DOM.enable");
      await c("CSS.enable");
      const document = await c("DOM.getDocument");
      const { nodeId } = await c("DOM.querySelector", { nodeId: document.root.nodeId, selector: ".fn-mobile-update" });
      await c("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["active"] });
      assert.deepEqual(await tabColors(".fn-mobile-update"), selectedPalette);
      await c("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
      await js("document.querySelector('.fn-gallery-mobile a').focus()");
      await key("Tab", 9);
      assert.equal(await js("document.activeElement.getAttribute('href')"), "/field-notes/reminders");
      await key("Tab", 9);
      assert.equal(await js("document.activeElement.className"), "fn-mobile-update");
      assert.deepEqual(await tabColors(".fn-mobile-update"), selectedPalette);
      assert.deepEqual(await js("(() => { const s=getComputedStyle(document.activeElement); return [s.outlineStyle,s.outlineWidth,s.outlineColor]; })()"), ["solid","2px","rgb(69, 105, 82)"]);
      await js("document.activeElement.blur()");
      await js("window.scrollTo(0, document.body.scrollHeight)");
      await until("document.querySelector('.fn-journal').getBoundingClientRect().bottom < document.querySelector('.fn-mobile-dock').getBoundingClientRect().top");
      const [x, y] = await js(`(() => {const r=document.querySelector('.fn-mobile-update').getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)];})()`);
      await c("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{x,y}] });
      await c("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await until("document.activeElement?.id==='fn-update-composer' && document.querySelector('.fn-camera-capture').getBoundingClientRect().top >= 0 && document.querySelector('.fn-camera-capture').getBoundingClientRect().bottom < innerHeight && getComputedStyle(document.querySelector('.fn-mobile-dock')).visibility==='visible'");
      assert.equal(await js("document.querySelector('#fn-note').matches(':focus')"), false);
      const [noteX, noteY] = await js(`(() => {
        const r = document.querySelector("#fn-note").getBoundingClientRect();
        return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
      })()`);
      await c("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{x:noteX,y:noteY}] });
      await c("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await until("document.activeElement?.id==='fn-note' && getComputedStyle(document.querySelector('.fn-mobile-dock')).visibility==='hidden'");
      console.log(`${width}×${height}: composer opens without editable focus; note receives focus only after tap PASS`);
      await js("document.activeElement.blur()");
      await until("getComputedStyle(document.querySelector('.fn-mobile-dock')).visibility==='visible'");
      assert.equal(await js(`(() => {
        const camera = document.querySelector('#fn-camera');
        const library = document.querySelector('#fn-photo');
        const cameraLabel = camera.labels[0];
        const libraryLabel = library.labels[0];
        const watered = getComputedStyle(document.querySelector(".fn-care .fn-water button"));
        const chooser = getComputedStyle(libraryLabel);
        return ["borderTopWidth","borderTopStyle","borderTopColor","borderRadius","color","fontWeight","backgroundColor"].every(key => chooser[key] === watered[key]) &&
          chooser.borderTopStyle === "solid" && chooser.backgroundColor === "rgba(0, 0, 0, 0)" &&
          getComputedStyle(cameraLabel).backgroundColor === "rgb(227, 237, 223)" &&
          cameraLabel === document.querySelector('.fn-photo-actions').firstElementChild &&
          cameraLabel.getBoundingClientRect().top < document.querySelector('#fn-note').getBoundingClientRect().top &&
          cameraLabel.getClientRects().length > 0 && cameraLabel.textContent.trim() === "Take photo" &&
          getComputedStyle(cameraLabel).backgroundColor !== getComputedStyle(libraryLabel).backgroundColor &&
          camera.accept === "image/*" && camera.getAttribute("capture") === "environment" &&
          !library.hasAttribute("capture") && libraryLabel.innerText.trim() === "Choose photo";
      })()`), true);
      await js(`(() => {
        window.fixturePhotoPosts = [];
        const realFetch = window.fetch;
        window.fetch = async (url, options) => {
          if (typeof url === "string" && url.endsWith("/updates") && options?.method === "POST") {
            const body = options.body;
            const file = body.get("photo");
            window.fixturePhotoPosts.push({ name: file?.name, type: file?.type, size: file?.size, note: body.get("note") });
            return new Response(JSON.stringify({ id: body.get("requestId"), status: "PENDING", attempts: 0 }), { status: 202 });
          }
          return realFetch(url, options);
        };
        const note = document.querySelector('#fn-note');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(note, "Keep this test note");
        note.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      async function attach(selector, filename) {
        await js(`(async () => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 48;
          const context = canvas.getContext("2d");
          context.fillStyle = "#456952";
          context.fillRect(0, 0, 48, 48);
          const jpeg = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg"));
          const files = new DataTransfer();
          files.items.add(new File([jpeg], ${JSON.stringify(filename)}, {type:"image/jpeg"}));
          const input = document.querySelector(${JSON.stringify(selector)});
          input.files = files.files;
          input.dispatchEvent(new Event("change", {bubbles:true}));
        })()`);
        await until(`document.querySelector('.fn-photo-preview figcaption')?.textContent.includes(${JSON.stringify(filename)}) && document.querySelector('.fn-photo-preview img')?.naturalWidth===48`);
        assert.equal(await js(`document.querySelector(${JSON.stringify(selector)}).value`), "");
      }
      await attach("#fn-camera", "fixture-fresh.jpg");
      await js("document.querySelector('#fn-camera').dispatchEvent(new Event('cancel',{bubbles:true}));document.querySelector('#fn-camera').dispatchEvent(new Event('change',{bubbles:true}));");
      assert.equal(await js("document.querySelector('#fn-note').value"), "Keep this test note");
      assert.equal(await js("document.querySelector('.fn-photo-preview figcaption').textContent.includes('fixture-fresh.jpg')"), true);
      const firstPreview = await js("document.querySelector('.fn-photo-preview img').src");
      await attach("#fn-camera", "fixture-fresh.jpg");
      assert.notEqual(await js("document.querySelector('.fn-photo-preview img').src"), firstPreview);
      assert.equal(await js("window.fixturePhotoPosts.length"), 0);
      await js("document.querySelector('button[type=submit]').click()");
      await until("!document.querySelector('.fn-photo-preview') && document.querySelector('.fn-composer [role=status]')?.textContent.includes('received')");
      await attach("#fn-photo", "fixture-library.jpg");
      assert.equal(await js("window.fixturePhotoPosts.length"), 1);
      await js("document.querySelector('button[type=submit]').click()");
      await until("window.fixturePhotoPosts.length===2 && !document.querySelector('.fn-photo-preview')");
      const photoRequests = await js("window.fixturePhotoPosts");
      assert.deepEqual(photoRequests.map(p=>[p.name,p.type,p.note]), [
        ["fixture-fresh.jpg","image/jpeg","Keep this test note"],
        ["fixture-library.jpg","image/jpeg",null],
      ]);
      assert(photoRequests.every(p=>p.size>0));
      console.log(`${width}×${height}: camera-first, outlined chooser, both previews, cancel, reselect, explicit multipart Save PASS (uploads intercepted)`);
      await js("document.querySelector('.fn-gallery-mobile a').click()");
      await until("document.querySelector('.fn-gallery-mobile a')?.getAttribute('aria-current') === 'page' && document.querySelector('h1')?.textContent === 'Plant gallery' && !document.querySelector('.fn-mobile-update') && !!document.querySelector('.fn-gallery-mobile a[href=\"/field-notes/add\"]')");
      assert.deepEqual(await tabSlots(), gallerySlots);
      console.log(`${width}×${height}: one row, unchanged tab positions, neutral/pressed/keyboard tab styles, tap focus and no overlap PASS`);
    } else {
      assert.equal(await js("document.querySelector('.fn-mobile-dock').getClientRects().length"), 0);
      assert.equal(await js("document.querySelector('.fn-detail-nav > .fn-back').getClientRects().length"), 1);
      assert.equal(await js("document.querySelector('#fn-camera').getClientRects().length"), 0);
      assert.equal(await js("document.querySelector('#fn-photo-desktop').labels[0].innerText.trim()"), "Add a photo");
    }
    await cmd("Target.closeTarget", { targetId });
    console.log(`${mode} ${width}×${height}: keyboard focus, sage ring, search and room filter PASS`);
    return;
  }
  await js(
    `document.querySelector('[aria-label="Open journal for ${plant}"]').click()`,
  );
  await until(
    `document.querySelector('h1')?.textContent===${JSON.stringify(plant)} && !!document.querySelector('textarea')`,
  );
  await shot("journal");
  if (mode === "phone") {
    await js("document.querySelector('.fn-mobile-update').click()");
    await until("document.activeElement?.id==='fn-update-composer'");
  }
  assert.equal(
    await js("document.documentElement.scrollWidth <= innerWidth+1"),
    true,
  );
  await js(
    `document.querySelector('[aria-label="Log watering for ${plant}"]').click()`,
  );
  await until(`!!document.querySelector('[aria-label="Undo watering"]')`);
  await js(`document.querySelector('[aria-label="Undo watering"]').click()`);
  await until(
    `document.querySelector('.fn-water [role=status]')?.textContent==='Watered entry undone.'`,
  );
  async function sendNote(note) {
    await js(
      `{const t=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(note)});t.dispatchEvent(new Event('input',{bubbles:true}));}`,
    );
    await until(`!document.querySelector('button[type=submit]').disabled`);
    await js("document.querySelector('button[type=submit]').click()");
  }
  const note = mode + " browser fixture " + Date.now();
  if (mode === "phone") {
    // Re-encode our generated fixture illustration as a small phone-upload PNG.
    await js(
      `(async()=>{const image=document.querySelector('.fn-hero img');await image.decode();const canvas=document.createElement('canvas');canvas.width=360;canvas.height=270;canvas.getContext('2d').drawImage(image,0,0,360,270);const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));const transfer=new DataTransfer();transfer.items.add(new File([blob],'fixture-plant.png',{type:'image/png'}));const input=document.querySelector('#fn-photo');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    await until(
      "document.querySelector('.fn-photo-preview figcaption')?.textContent.includes('fixture-plant.png')",
    );
  }
  await sendNote(note);
  await until(
    `document.querySelector('.fn-composer [role=status]')?.textContent.includes('received') || document.querySelector('.fn-composer [role=status]')?.textContent.includes('saved')`,
  );
  // Leave the journal, come back, and verify the saved observation and distinct advice.
  const galleryBack = mode === "phone" ? ".fn-gallery-mobile a" : "a.fn-back";
  await js(`document.querySelector(${JSON.stringify(galleryBack)}).click()`);
  await until("document.querySelector('h1')?.textContent==='Plant gallery'");
  await js(
    `document.querySelector('[aria-label="Open journal for ${plant}"]').click()`,
  );
  await until(
    `Array.from(document.querySelectorAll('.fn-journal li')).some(e=>e.textContent.includes(${JSON.stringify(note)}) && e.querySelector('.fn-suggestion'))`,
    25000,
  );
  if (mode === "phone")
    await until(
      `Array.from(document.querySelectorAll(".fn-journal li")).some(e=>e.textContent.includes(${JSON.stringify(note)}) && e.querySelector("img")?.naturalWidth > 0)`,
    );
  if (mode === "desktop") {
    const prior = await js(
      "document.querySelectorAll('.fn-job[data-job-id] .fn-chip').length",
    );
    const failed = "[fixture:offline]";
    await sendNote(failed);
    await until(
      `document.querySelectorAll('.fn-job[data-job-id] .fn-chip').length > ${prior}`,
      30000,
    );
    const before = await fetch(
      new URL("/api/field-notes/plants/" + id, origin),
    ).then((r) => r.json());
    const failedJobs = before.updates.filter((j) => j.status === "FAILED");
    assert(failedJobs.length > 0);
    assert(!before.history.some((h) => h.note === failed));
    await js(
      "[...document.querySelectorAll('.fn-job button')].find(b=>b.textContent==='Retry update').click()",
    );
    await wait(1000);
    const after = await fetch(
      new URL("/api/field-notes/plants/" + id, origin),
    ).then((r) => r.json());
    assert.equal(after.updates.length, before.updates.length);
    assert(
      after.updates.some(
        (j) => j.id === failedJobs[0].id && j.status !== "FAILED",
      ),
    );
    console.log("Failure stayed out of history and retry reused its job.");
  }
  await cmd("Target.closeTarget", { targetId });
  console.log(
    `${mode} ${width}×${height}: gallery image, journal, watering/undo, note submit, navigate away and recover, advice, no horizontal overflow PASS`,
  );
}
try {
  await test("desktop", 1, "Window fern", 1440, 900);
  await test("phone", 2, "Kitchen pothos", 390, 844);
  if (process.env.FIELD_NOTES_FOCUS_ONLY === "yes" || process.env.FIELD_NOTES_DISMISS_ONLY === "yes")
    await test("phone", 2, "Kitchen pothos", 320, 640);
} finally {
  clearTimeout(timer);
  ch.kill("SIGTERM");
  await wait(350);
  await rm(profile, {
    recursive: true,
    force: true,
    maxRetries: 3,
    retryDelay: 100,
  });
}
