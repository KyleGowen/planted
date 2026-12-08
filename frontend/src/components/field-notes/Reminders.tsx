"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClock, ArrowUpRight, CalendarPlus, Sprout, X } from "lucide-react";
import { call, requestId } from "@/lib/fieldNotes";
import { plantImageSrc } from "@/lib/plantMediaUrl";
import styles from "./Reminders.module.css";

const endpoint = "/api/field-notes/reminders";
const queryKey = ["field-notes", "reminders"];
type Kind = "CHECK" | "WATER" | "FERTILIZE" | "PRUNE";
type Group = "PAST_DUE" | "TODAY" | "COMING_UP";
type Plant = { id: number; name: string; location?: string; today: string };
type Reminder = {
  id: string; plantId: number; plantName: string; room?: string; photoUrl?: string;
  kind: Kind; group: Group; dueOn?: string; daysLate?: number; lastCareOn?: string;
  repeatDays?: number; snoozed: boolean; revision: number;
};
type Schedule = { plants: Plant[]; reminders: Reminder[] };
type Operation = { operationId: string; changedCount: number; undone: boolean };
type Notice = { label: string; undo?: string };
const info: Record<Kind, { name: string; action: string; last: string }> = {
  CHECK: { name: "Soil check", action: "Log check", last: "Last checked" },
  WATER: { name: "Watering", action: "Log watering", last: "Last watered" },
  FERTILIZE: { name: "Fertilizing", action: "Log fertilizing", last: "Last fertilized" },
  PRUNE: { name: "Pruning", action: "Log pruning", last: "Last pruned" },
};
const groups: { id: Group; title: string; empty: string }[] = [
  { id: "PAST_DUE", title: "Past due", empty: "" },
  { id: "TODAY", title: "Today", empty: "Nothing due today." },
  { id: "COMING_UP", title: "Coming up", empty: "No upcoming reminders yet." },
];
const dateLabel = (date: string) =>
  new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(date + "T00:00:00Z"));
const dates = (r: Reminder) =>
  r.group === "PAST_DUE" ? (r.daysLate ? r.daysLate + (r.daysLate === 1 ? " day late" : " days late") : "Past due") :
  r.group === "TODAY" ? "Due today" : r.dueOn ? dateLabel(r.dueOn) : "Coming up";
const post = <T,>(path: string, body?: unknown) =>
  call<T>(endpoint + path, { method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });

function Cover({ source }: { source?: string }) {
  const url = plantImageSrc(source);
  const [failed, setFailed] = useState("");
  return (
    <span className={styles.cover} aria-hidden="true">
      {url && url !== failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" loading="lazy" onError={() => setFailed(url)} />
      ) : <Sprout size={23} strokeWidth={1.3} />}
    </span>
  );
}

export function Reminders() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey, queryFn: () => call<Schedule>(endpoint), refetchInterval: 60_000 });
  const data = query.data;
  const pastDue = data?.reminders.filter((r) => r.group === "PAST_DUE").length ?? 0;
  const [pending, setPending] = useState("");
  const [err, setErr] = useState("");
  const [formError, setFormError] = useState("");
  const [note, setNote] = useState<Notice | null>(null);
  const [plantId, setPlantId] = useState<number | null>(null);
  const [kind, setKind] = useState<Kind>("CHECK");
  const [date, setDate] = useState("");
  const [repeat, setRepeat] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const inFlightIds = useRef(new Map<string, string>());
  const undo = note?.undo;
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setNote((old) => old?.undo === undo ? { label: old.label } : old), 5_000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey }),
      qc.invalidateQueries({ queryKey: ["field-notes", "plant"] }),
    ]);
  }

  async function run(key: string, fn: () => Promise<void>, message: string, inDialog = false) {
    if (lock.current) return;
    lock.current = true;
    setPending(key);
    setErr("");
    setFormError("");
    try {
      await fn();
      await refresh();
    } catch {
      (inDialog ? setFormError : setErr)(message);
      await refresh();
    } finally {
      lock.current = false;
      setPending("");
    }
  }

  function nextId(signature: string) {
    const previous = inFlightIds.current.get(signature);
    if (previous) return previous;
    const id = requestId();
    inFlightIds.current.set(signature, id);
    return id;
  }

  function startAdd() {
    const first = data?.plants[0];
    if (!first) return;
    setPlantId(first.id);
    setDate(first.today);
    setKind("CHECK");
    setRepeat("");
    setFormError("");
    dialog.current?.showModal();
  }

  function add(e: FormEvent) {
    e.preventDefault();
    if (plantId === null || !date) return;
    const repeatDays = repeat ? Number(repeat) : undefined;
    const signature = "add:" + [plantId,kind,date,repeatDays].join(":");
    void run("add", async () => {
      await post<{ id: string }>("", { requestId: nextId(signature), plantId, kind, dueOn: date, repeatDays });
      inFlightIds.current.delete(signature);
      dialog.current?.close();
      setNote({ label: "Reminder added." });
    }, "Could not add this reminder. Check the date and try again.", true);
  }

  function act(r: Reminder, action: "SNOOZE" | "LOG") {
    const signature = r.id + ":" + action;
    const requestKey = signature + ":" + r.revision;
    void run(signature, async () => {
      const result = await post<Operation>("/" + r.id + "/actions", {
        requestId: nextId(requestKey), action, expectedRevision: r.revision, ...(action === "SNOOZE" ? { days: 1 } : {}),
      });
      inFlightIds.current.delete(requestKey);
      setNote({ label: action === "SNOOZE" ? "Snoozed for a day." : "Care logged.", undo: result.operationId });
    }, "Could not confirm the action. Check the reminder before trying again.");
  }

  function clear() {
    void run("clear", async () => {
      const result = await post<Operation>("/clear-overdue", { requestId: nextId("clear") });
      inFlightIds.current.delete("clear");
      setNote(result.changedCount === 0
        ? { label: "There are no overdue reminders to clear." }
        : { label: result.changedCount + (result.changedCount === 1 ? " overdue reminder cleared." : " overdue reminders cleared."),
            undo: result.operationId });
    }, "Could not confirm that overdue reminders were cleared. Try again.");
  }

  function undoLast(id: string) {
    void run("undo", async () => {
      await post<Operation>("/operations/" + id + "/undo");
      setNote({ label: "Undone." });
    }, "Could not undo this action. The reminders may have changed on another device.");
  }

  return (
    <div className={styles.reminders}>
      <header className={styles.head}>
        <div>
          <p className={styles.eyebrow}>Field Notes</p>
          <h1>Care reminders</h1>
          <p className={styles.subtitle}>The next small thing each plant needs.</p>
        </div>
        <div className={styles.topActions}>
          {pastDue > 0 && <button type="button" className={styles.clear} disabled={!!pending} onClick={clear}>
            {pending === "clear" ? "Clearing…" : "Clear all overdue"}
          </button>}
          <button type="button" className={styles.add} disabled={!!pending || !data?.plants.length}
            onClick={startAdd} aria-label="Add reminder">
            <CalendarPlus size={17} aria-hidden="true" /> Reminder
          </button>
        </div>
      </header>

      {err && <p className={styles.message} role="alert">{err}</p>}
      {note && <div className={styles.notice}>
        <span role="status">{note.label}</span>
        {note.undo && <button type="button" className={styles.undo} disabled={!!pending}
          onClick={() => undoLast(note.undo!)}>Undo</button>}
      </div>}
      {!data && (query.isError
        ? <p role="alert">Could not load reminders. <button type="button" className={styles.undo}
            onClick={() => query.refetch()}>Try again</button></p>
        : <p role="status">Opening reminders…</p>)}
      {data && groups.map((group) => {
        const rows = data.reminders.filter((r) => r.group === group.id);
        if (!rows.length && group.id === "PAST_DUE") return null;
        return (
          <section key={group.id} aria-labelledby={"reminder-" + group.id} data-group={group.id} className={styles.group}>
            <h2 id={"reminder-" + group.id}>{group.title}</h2>
            {!rows.length ? <p className={styles.empty}>{group.empty}</p> : (
              <ul className={styles.list}>
                {rows.map((r) => <li key={r.id} className={styles.card} data-reminder-id={r.id}>
                  <Link className={styles.plant} href={"/field-notes/" + r.plantId}>
                    <Cover source={r.photoUrl} />
                    <span className={styles.titleBlock}>
                      <span className={styles.title}>{r.plantName} <ArrowUpRight size={13} aria-hidden="true" /></span>
                      <span className={styles.room}>{r.room || "At home"}</span>
                    </span>
                  </Link>
                  <div className={styles.meta}>
                    <strong>{info[r.kind].name}</strong>
                    <span className={styles.due}>{dates(r)}</span>
                    <span className={styles.last}>{r.lastCareOn ? info[r.kind].last + " " + dateLabel(r.lastCareOn) : "No previous care logged"}</span>
                    {r.snoozed && <span className={styles.last}>Snoozed</span>}
                  </div>
                  <div className={styles.actions}>
                    <button type="button" className={styles.outline} disabled={!!pending} onClick={() => act(r,"LOG")}>
                      {pending === r.id + ":LOG" ? "Saving…" : info[r.kind].action}
                    </button>
                    <button type="button" className={styles.snooze} disabled={!!pending} onClick={() => act(r,"SNOOZE")}
                      aria-label={"Snooze " + info[r.kind].name.toLowerCase() + " for " + r.plantName + " one day"}
                      title="Snooze one day"><AlarmClock size={15} aria-hidden="true" /> Snooze</button>
                  </div>
                </li>)}
              </ul>
            )}
          </section>
        );
      })}

      <dialog ref={dialog} className={styles.dialog} aria-labelledby="new-reminder-title"
        onCancel={(e) => { if (pending) e.preventDefault(); }}>
        <form onSubmit={add}>
          <div className={styles.dialogHeading}>
            <h2 id="new-reminder-title">Add reminder</h2>
            <button type="button" aria-label="Close" className={styles.close} disabled={!!pending}
              onClick={() => dialog.current?.close()}><X size={19} aria-hidden="true" /></button>
          </div>
          <label>Plant<select value={plantId ?? ""} onChange={(e) => {
            const id = Number(e.target.value); setPlantId(id);
            setDate(data?.plants.find((p) => p.id === id)?.today ?? "");
          }} required>
            {data?.plants.map((p) => <option key={p.id} value={p.id}>{p.name}{p.location ? " · " + p.location : ""}</option>)}
          </select></label>
          <label>Care<select value={kind} onChange={(e) => setKind(e.target.value as Kind)} required>
            {Object.entries(info).map(([value, m]) => <option key={value} value={value}>{m.name}</option>)}
          </select></label>
          <label>Due date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
          <label>Repeat every <span className={styles.optional}>(optional)</span>
            <input type="number" inputMode="numeric" min={1} max={365} value={repeat} placeholder="Number of days"
              onChange={(e) => setRepeat(e.target.value)} />
          </label>
          {formError && <p role="alert" className={styles.message}>{formError}</p>}
          <div className={styles.dialogActions}>
            <button type="button" className={styles.clear} disabled={!!pending} onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit" className={styles.add} disabled={!!pending}>{pending === "add" ? "Adding…" : "Add reminder"}</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
