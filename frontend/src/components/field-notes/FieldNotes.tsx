"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Droplet,
  ImageIcon,
  Leaf,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Sprout,
  X,
} from "lucide-react";
import {
  call,
  endpoint,
  fileIssue,
  matchesPlant,
  plantLabel,
  requestId,
  type CareCorrection,
  type Job,
  type JournalEntry,
  type PlantJournal,
  type Specimen,
} from "@/lib/fieldNotes";
import { plantImageSrc } from "@/lib/plantMediaUrl";
import { HistoricalPhotoViewer } from "./HistoricalPhotoViewer";
import { PlantIdSuggestions, usePlantIdentification } from "./PlantIdentification";

const catalogKey = ["field-notes", "plants"];
const archiveKey = ["field-notes", "archived-plants"];
const detailKey = (id: number) => ["field-notes", "plant", id];
const dateLabel = (value: string) =>
  new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
function PlantPhoto({
  url,
  alt,
  priority = false,
}: {
  url?: string | null;
  alt: string;
  priority?: boolean;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const src = plantImageSrc(url);
  // Show local originals through the same-origin proxy; do not call an external image optimizer.
  return src && broken !== src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      className="fn-photo"
      fetchPriority={priority ? "high" : "auto"}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      onError={() => setBroken(src)}
    />
  ) : (
    <div className="fn-no-photo">
      <Sprout size={44} strokeWidth={1} />
      <span>No photo yet</span>
    </div>
  );
}
function QuickCare({ plant, kind = "WATER" }: { plant: Specimen; kind?: "WATER" | "FERTILIZE" }) {
  const isWater = kind === "WATER";
  const actionLabel = isWater ? "watering" : "fertilizing";
  const savedLabel = isWater ? "Watered" : "Fertilized";
  const qc = useQueryClient();
  const [undo, setUndo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [status, setStatus] = useState("");
  const key = useRef<string | null>(null),
    lock = useRef(false);
  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), 5000);
    return () => window.clearTimeout(t);
  }, [undo]);
  async function act() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setErr("");
    try {
      if (undo) {
        await call(
          isWater ? endpoint(plant.id) + "/watered/" + undo : "/api/field-notes/reminders/operations/" + undo + "/undo",
          { method: isWater ? "DELETE" : "POST" },
        );
        setUndo(null);
        setStatus(savedLabel + " entry undone.");
      } else {
        const id = key.current ?? (key.current = requestId());
        if (isWater) {
          const result = await call<{ id: string }>(
            endpoint(plant.id) + "/watered?requestId=" + id,
            { method: "POST" },
          );
          setUndo(result.id);
        } else {
          const result = await call<{ operationId: string }>(
            "/api/field-notes/reminders/plants/" + plant.id + "/log",
            { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: id, kind }) },
          );
          setUndo(result.operationId);
        }
        key.current = null;
        setStatus(savedLabel + " entry saved.");
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: detailKey(plant.id) }),
        qc.invalidateQueries({ queryKey: ["field-notes", "reminders"] }),
      ]);
    } catch {
      setErr(
        undo
          ? "Could not undo. Refresh to check the journal."
          : "Could not confirm " + actionLabel + ". Tap again to retry.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="fn-water">
      <button
        className="fn-chip"
        type="button"
        onClick={act}
        disabled={busy}
        aria-label={
          undo ? "Undo " + actionLabel : "Log " + actionLabel + " for " + plantLabel(plant)
        }
      >
        {isWater ? <Droplet size={16} aria-hidden="true" /> : <Sprout size={16} aria-hidden="true" />}
        {busy ? "Saving…" : undo ? "Undo " + actionLabel : savedLabel}
      </button>
      <span className="fn-sr" role="status">
        {status}
      </span>
      {err && <small role="alert">{err}</small>}
    </div>
  );
}
function ArchivedPlants() {
  const [open, setOpen] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false);
  const toggle = useRef<HTMLElement>(null);
  const qc = useQueryClient();
  const archive = useQuery({
    queryKey: archiveKey,
    queryFn: () => call<Specimen[]>("/api/field-notes/archived-plants"),
    enabled: open,
    refetchOnWindowFocus: true,
  });

  async function restore(plant: Specimen) {
    if (lock.current) return;
    lock.current = true;
    setRestoring(plant.id);
    setError("");
    setStatus("");
    try {
      await call(`/api/plants/${plant.id}/restore`, { method: "POST" });
      await qc.cancelQueries({ queryKey: archiveKey });
      qc.setQueryData<Specimen[]>(archiveKey, old => old?.filter(item => item.id !== plant.id));
      setStatus(`${plantLabel(plant)} restored to your gallery.`);
      toggle.current?.focus();
      void qc.invalidateQueries({ queryKey: ["field-notes"] });
    } catch {
      setError("Could not restore this plant. Try again.");
    } finally {
      lock.current = false;
      setRestoring(null);
    }
  }

  return (
    <details className="fn-archive" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary ref={toggle}>Archived plants</summary>
      <p className="fn-hint">Removed plants are kept here with their photos and care history.</p>
      {archive.isError ? (
        <p role="alert">Could not load archived plants. <button type="button" className="fn-chip" onClick={() => void archive.refetch()}>Try again</button></p>
      ) : !archive.data ? (
        open && <p role="status">Opening archive…</p>
      ) : archive.data.length ? (
        <ul>
          {archive.data.map(plant => (
            <li key={plant.id}>
              <div><strong>{plantLabel(plant)}</strong>{plant.location && <small>{plant.location}</small>}</div>
              <button className="fn-chip" type="button" disabled={restoring !== null}
                aria-label={`Restore ${plantLabel(plant)}`} onClick={() => void restore(plant)}>
                {restoring === plant.id ? "Restoring…" : "Restore"}
              </button>
            </li>
          ))}
        </ul>
      ) : <p>No archived plants.</p>}
      {error && <p role="alert" className="fn-error">{error}</p>}
      {status && <p role="status" className="fn-status">{status}</p>}
    </details>
  );
}

function RemovePlant({ plant }: { plant: PlantJournal }) {
  const qc = useQueryClient();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await call(`/api/plants/${plant.id}`, { method: "DELETE" });
      await qc.cancelQueries({ queryKey: catalogKey });
      qc.setQueryData<Specimen[]>(catalogKey, old => old?.filter(item => item.id !== plant.id));
      void qc.invalidateQueries({ queryKey: ["field-notes"], refetchType: "none" });
      void qc.invalidateQueries({ queryKey: catalogKey });
      dialog.current?.close();
      router.replace("/field-notes");
    } catch {
      setError("Could not remove this plant. Try again.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <button className="fn-chip fn-remove-plant" type="button" aria-haspopup="dialog"
        onClick={() => { setError(""); dialog.current?.showModal(); }}>
        <Archive size={15} aria-hidden="true" /> Remove plant
      </button>
      <dialog ref={dialog} className="fn-archive-dialog" aria-labelledby="fn-remove-title"
        aria-describedby="fn-remove-description" onCancel={event => { if (lock.current) event.preventDefault(); }}>
        <h2 id="fn-remove-title">Remove {plantLabel(plant)}?</h2>
        <p id="fn-remove-description">
          It will no longer appear in the gallery, reminders, or Frame Mode.
          Its photos and care history stay in Archived plants, where you can restore it.
        </p>
        {error && <p role="alert" className="fn-error">{error}</p>}
        <div className="fn-actions">
          <button type="button" className="fn-chip" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="button" className="fn-primary fn-remove-confirm" disabled={busy} onClick={() => void remove()}>
            {busy ? "Removing…" : "Remove plant"}
          </button>
        </div>
      </dialog>
    </>
  );
}

function Gallery({ plants }: { plants: Specimen[] }) {
  const [query, setQuery] = useState("");
  const [room, setRoom] = useState("");
  const rooms = Array.from(
    new Set(
      plants
        .map((p) => p.location)
        .filter((loc): loc is string => Boolean(loc)),
    ),
  ).sort();
  const visible = plants.filter(
    (p) => matchesPlant(p, query) && (!room || room === p.location),
  );
  return (
    <>
      <header className="fn-heading fn-gallery-heading">
        <div>
          <p className="fn-key">The home collection</p>
          <h1>Plant gallery</h1>
          <p>Photos and field notes from around the house.</p>
        </div>
        <Link className="fn-chip fn-gallery-add" href="/field-notes/add">
          <Plus size={16} aria-hidden="true" />
          Add plant
        </Link>
      </header>
      <div className="fn-tools">
        <label className="fn-search">
          <Search size={17} />
          <input
            type="search"
            aria-label="Search plant name, room, genus or species"
            placeholder="Find a plant or room"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="fn-room-control">
          <span className="fn-room-size" aria-hidden="true">{room || "All rooms"}</span>
          <select
            aria-label="Filter by room"
            value={room}
            onChange={(e) => setRoom(e.target.value)}
          >
            <option value="">All rooms</option>
            {rooms.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <ChevronDown className="fn-room-chevron" size={15} aria-hidden="true" />
        </div>
      </div>
      <div className="fn-rule">
        <span>
          {visible.length} {visible.length === 1 ? "plant" : "plants"}
        </span>
      </div>
      <div className="fn-grid">
        {visible.map((p, i) => (
          <article className="fn-card" key={p.id}>
            <Link
              href={"/field-notes/" + p.id}
              aria-label={"Open journal for " + plantLabel(p)}
            >
              <div className="fn-image">
                <PlantPhoto
                  url={p.photoUrl}
                  alt={plantLabel(p)}
                  priority={i === 0}
                />
              </div>
              <div className="fn-caption">
                <div>
                  <p className="fn-key">{p.location || "At home"}</p>
                  <h2>{plantLabel(p)}</h2>
                </div>
                <ArrowUpRight className="fn-journal-arrow" size={19} aria-hidden="true" />
              </div>
            </Link>
            <QuickCare plant={p} />
          </article>
        ))}
      </div>
      {!visible.length && (
        <p>
          {plants.length
            ? "No plants match that search."
            : "No plants in this collection yet."}
        </p>
      )}
      <ArchivedPlants />
    </>
  );
}
function AddUpdate({ id }: { id: number }) {
  const qc = useQueryClient();
  const [note, setNote] = useState(""),
    [photo, setPhoto] = useState<{ file: File; preview: string } | null>(null),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [message, setMessage] = useState("");
  const key = useRef<string | null>(null),
    lock = useRef(false);
  const previewUrl = photo?.preview;
  useEffect(
    () => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); },
    [previewUrl],
  );
  function selectPhoto(e: ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    // Draft state, not the browser input, owns the attachment. The same file can be chosen again.
    e.currentTarget.value = "";
    if (!file) return; // Cancelling either native picker leaves the entire draft intact.
    const issue = fileIssue(file);
    setErr(issue ?? "");
    if (issue) return;
    setMessage("");
    key.current = null;
    setPhoto({ file, preview: URL.createObjectURL(file) });
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (lock.current || (!note.trim() && !photo)) return;
    lock.current = true;
    setBusy(true);
    setErr("");
    setMessage("");
    try {
      const data = new FormData();
      data.append("requestId", key.current ?? (key.current = requestId()));
      if (note.trim()) data.append("note", note.trim());
      if (photo) data.append("photo", photo.file);
      const accepted = await call<Job>(endpoint(id) + "/updates", {
        method: "POST",
        body: data,
      });
      key.current = null;
      setNote("");
      setPhoto(null);
      setMessage(
        accepted.status === "SAVED"
          ? "Update saved."
          : "Update received. You can leave this page.",
      );
      await qc.invalidateQueries({ queryKey: detailKey(id) });
    } catch {
      setErr(
        "Could not confirm your update. Your inputs are still here; try again.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="fn-composer"
      id="fn-update-composer"
      tabIndex={-1}
      aria-labelledby="fn-composer-heading"
      onSubmit={submit}
    >
      <div className="fn-section-label">
        <BookOpen size={18} />
        <p className="fn-key">In the field</p>
      </div>
      <h2 id="fn-composer-heading">Add an update</h2>
      <div className="fn-photo-actions">
        <label className="fn-file fn-camera-capture" htmlFor="fn-camera">
          <Camera size={17} aria-hidden="true" />
          Take photo
          <input
            id="fn-camera"
            type="file"
            accept="image/*"
            capture="environment"
            disabled={busy}
            onChange={selectPhoto}
          />
        </label>
        <label className="fn-file fn-chip" htmlFor="fn-photo">
          <ImageIcon size={17} aria-hidden="true" />
          Choose photo
          <input
            id="fn-photo"
            type="file"
            accept="image/jpeg,image/png"
            disabled={busy}
            onChange={selectPhoto}
          />
        </label>
      </div>
      {photo && (
        <figure className="fn-photo-preview">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.preview} alt="Draft photo" />
          <figcaption>
            {photo.file.name}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                key.current = null;
                setPhoto(null);
                setErr("");
              }}
            >
              Remove photo
            </button>
          </figcaption>
        </figure>
      )}
      <label htmlFor="fn-note">What did you notice?</label>
      <textarea
        id="fn-note"
        maxLength={180}
        rows={3}
        placeholder="A new leaf, a dry top inch, a change in light…"
        value={note}
        disabled={busy}
        onChange={(e) => {
          key.current = null;
          setNote(e.target.value);
          setMessage("");
        }}
      />
      <p className="fn-hint">
        Type or use keyboard dictation. A note or a photo is enough.
      </p>
      <label className="fn-file fn-desktop-photo" htmlFor="fn-photo-desktop">
        <Camera size={17} aria-hidden="true" />
        {photo ? photo.file.name : "Add a photo"}
        <input
          id="fn-photo-desktop"
          type="file"
          accept="image/jpeg,image/png"
          disabled={busy}
          onChange={selectPhoto}
        />
      </label>
      <div className="fn-actions">
        <button
          className="fn-primary"
          type="submit"
          disabled={busy || (!note.trim() && !photo)}
        >
          {busy ? "Sending…" : "Save update"}
        </button>
        <span className="fn-hint">
          {photo ? "Photo attached" : "JPEG or PNG · 8 MB max"}
        </span>
      </div>
      <p
        role={err ? "alert" : "status"}
        className={err ? "fn-error" : "fn-status"}
      >
        {err || message}
      </p>
    </form>
  );
}
function CareSuggestion({ plantId, entry }: { plantId: number; entry: JournalEntry }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function act(action: "dismiss" | "remind") {
    if (lock.current || !entry.suggestionId) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const path = endpoint(plantId) + "/suggestions/" + entry.suggestionId;
      await call(path + (action === "remind" ? "/remind" : ""), {
        method: action === "dismiss" ? "DELETE" : "POST",
      });
      await qc.invalidateQueries({ queryKey: detailKey(plantId) });
      if (action === "remind") await qc.invalidateQueries();
    } catch {
      setError("Could not save that change. Try again.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="fn-suggestion">
      <span className="fn-key">Care suggestion</span>
      <p>{entry.suggestion}</p>
      {entry.suggestionId && (
        <div className="fn-suggestion-actions">
          {entry.suggestionAction === "SCHEDULED" ? <span role="status">Check reminder scheduled.</span>
            : entry.suggestionKind && (
                <button type="button" className="fn-chip" disabled={busy} onClick={() => act("remind")}>Remind me to check tomorrow</button>
              )}
          <button type="button" className="fn-chip" disabled={busy} onClick={() => act("dismiss")}>Dismiss suggestion</button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
function CorrectCare({ plantId, correction }: { plantId: number; correction: CareCorrection }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function undo() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await call(
        correction.legacyWater
          ? endpoint(plantId) + "/watered/" + correction.operationId
          : "/api/field-notes/reminders/operations/" + correction.operationId + "/undo",
        { method: correction.legacyWater ? "DELETE" : "POST" },
      );
      await qc.invalidateQueries({ queryKey: ["field-notes"] });
    } catch {
      setError("Could not undo this entry. The care schedule may have changed.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="fn-suggestion-actions">
      {confirming ? (
        <>
          <button type="button" className="fn-chip" disabled={busy} onClick={undo}>Undo entry</button>
          <button type="button" className="fn-chip" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
        </>
      ) : (
        <button type="button" className="fn-chip" onClick={() => setConfirming(true)}>Correct entry</button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
function PlantDetailsEditor({ plant }: { plant: PlantJournal }) {
  const qc = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  const identification = usePlantIdentification();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [room, setRoom] = useState("");
  const [description, setDescription] = useState("");
  const [speciesEdit, setSpeciesEdit] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const savedPhoto = [plant.latestPhotoUrl, plant.photoUrl].map(plantImageSrc).find(src =>
    src.startsWith("/images/") || src.startsWith("/api/field-notes/photos/") ||
    src.startsWith("/api/field-notes/creation-photos/"),
  );

  function start() {
    setName(plant.name ?? "");
    setRoom(plant.location ?? "");
    setDescription(plant.description ?? "");
    setSpeciesEdit(null);
    setNotice("");
    setError("");
    setOpen(true);
  }

  function close() {
    identification.reset();
    setOpen(false);
    trigger.current?.focus();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    if (!name.trim()) {
      setError("Enter a plant name.");
      return;
    }
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const updated = await call<Pick<PlantJournal, "name" | "location" | "description" | "species" | "genus">>(endpoint(plant.id) + "/details", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, room, description, species: speciesEdit ?? undefined }),
      });
      await qc.cancelQueries({ queryKey: detailKey(plant.id) });
      qc.setQueryData<PlantJournal>(detailKey(plant.id), current => current && {
        ...current, name: updated.name, location: updated.location ?? null, description: updated.description ?? null,
        species: updated.species ?? null, genus: updated.genus ?? null,
      });
      void qc.invalidateQueries({ queryKey: catalogKey });
      void qc.invalidateQueries({ queryKey: ["field-notes", "reminders"] });
      setNotice("Plant details saved.");
      close();
    } catch {
      setError("Could not save the plant details. Your edits are still here.");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="fn-plant-details">
      {plant.description && !open && <p className="fn-plant-description">{plant.description}</p>}
      <div className="fn-plant-detail-actions">
        <button ref={trigger} className="fn-chip" type="button" aria-expanded={open}
          aria-disabled={saving || undefined} onClick={() => { if (!lock.current) (open ? close : start)(); }}>
          <Pencil size={15} aria-hidden="true" /> Edit details
        </button>
        {!open && <RemovePlant plant={plant} />}
      </div>
      <p className="fn-status" role="status">{notice}</p>
      {open && (
        <form className="fn-composer fn-details-form" aria-label="Edit plant details" onSubmit={save}>
          <label htmlFor="fn-plant-name">Name</label>
          <input className="fn-details-input" id="fn-plant-name" value={name} maxLength={160} required
            disabled={saving} onChange={event => setName(event.target.value)} />
          <label htmlFor="fn-plant-species">Species or plant group</label>
          <input className="fn-details-input" id="fn-plant-species" value={speciesEdit ?? plant.species ?? ""}
            maxLength={120} placeholder="Unknown" disabled={saving} onChange={event => setSpeciesEdit(event.target.value)} />
          <PlantIdSuggestions identification={identification} photo={savedPhoto ?? null}
            selection={speciesEdit ?? plant.species ?? ""} disabled={saving} onChoose={setSpeciesEdit} />
          <label htmlFor="fn-plant-room">Room</label>
          <input className="fn-details-input" id="fn-plant-room" value={room} maxLength={120}
            disabled={saving} onChange={event => setRoom(event.target.value)} />
          <label htmlFor="fn-plant-description">Description</label>
          <textarea id="fn-plant-description" value={description} maxLength={4000}
            disabled={saving} onChange={event => setDescription(event.target.value)} />
          {error && <p className="fn-error" role="alert">{error}</p>}
          <div className="fn-actions">
            <button className="fn-primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save details"}</button>
            <button className="fn-chip" type="button" disabled={saving} onClick={close}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

function Detail({ id }: { id: number }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: detailKey(id),
    queryFn: () => call<PlantJournal>(endpoint(id)),
    refetchInterval: (state) =>
      state.state.data?.updates.some(
        (j) => j.status === "PENDING" || j.status === "RUNNING",
      )
        ? 1000
        : 60_000, // Recheck reminders as local dates and other devices change them.
    refetchOnMount: "always",
  });
  const [jobAction, setJobAction] = useState<{ id: string; action: "retry" | "dismiss" } | null>(null),
    [error, setError] = useState("");
  const jobLock = useRef(false);
  const data = q.data;
  const photoUrl = data?.latestPhotoUrl === undefined ? data?.photoUrl : data.latestPhotoUrl;
  useEffect(() => {
    if (photoUrl) void qc.invalidateQueries({ queryKey: catalogKey });
  }, [photoUrl, qc]);
  if (!data)
    return (
      <div role="status">
        {q.isError ? "Could not load this plant." : "Opening field notes…"}{" "}
        {q.isError && (
          <button className="fn-chip" onClick={() => q.refetch()}>
            Try again
          </button>
        )}
      </div>
    );
  const jobs = data.updates.filter((j) => j.status !== "SAVED");
  const corrections = new Map(data.careCorrections?.map((item) => [item.entryId, item]));
  async function actOnJob(j: Job, action: "retry" | "dismiss") {
    if (jobLock.current || j.status !== "FAILED") return;
    jobLock.current = true;
    setJobAction({ id: j.id, action });
    setError("");
    const jobPath = endpoint(id) + "/updates/" + j.id;
    try {
      await call(action === "retry" ? jobPath + "/retry" : jobPath, {
        method: action === "retry" ? "POST" : "DELETE",
      });
      if (action === "dismiss") {
        await qc.cancelQueries({ queryKey: detailKey(id) });
        qc.setQueryData<PlantJournal>(detailKey(id), (old) =>
          old ? { ...old, updates: old.updates.filter((item) => item.id !== j.id) } : old,
        );
      }
    } catch {
      setError(action === "dismiss" ? "Could not dismiss this update. Try again." : "Could not restart this update. Try again.");
    } finally {
      // Check for a cross-device change even when this request loses the race or the response is lost.
      await qc.invalidateQueries({ queryKey: detailKey(id) });
      jobLock.current = false;
      setJobAction(null);
    }
  }
  return (
    <>
      <div className="fn-detail-nav">
        <Link className="fn-back" href="/field-notes">
          <ArrowLeft size={15} />
          Gallery
        </Link>
        <a className="fn-jump fn-primary" href="#fn-note">
          Add update
        </a>
      </div>
      <header className="fn-heading fn-detail-heading">
        <p className="fn-key">{data.location || "At home"} · Plant journal</p>
        <h1>{plantLabel(data)}</h1>
        <p>{data.species ? <i>{data.species}</i> : "Species unknown"}</p>
        <PlantDetailsEditor key={id} plant={data} />
      </header>
      <div className="fn-detail-grid">
        <div className="fn-plate">
          <HistoricalPhotoViewer photos={data.photos ?? data.history} latest={photoUrl} plantName={plantLabel(data)}>
            <span className="fn-hero">
              <PlantPhoto url={photoUrl} alt={plantLabel(data)} priority />
            </span>
          </HistoricalPhotoViewer>
          <div className="fn-plate-caption">
            <span>Latest photograph</span>
            <span className="fn-care-cue">
              {data.careReminderDue && <span className="fn-care-cue-dot" aria-hidden="true" />}
              <Leaf size={16} aria-hidden="true" />
              <span className="fn-sr">
                {data.careReminderDue ? "Care reminder due" : "No care reminders due"}
              </span>
            </span>
          </div>
          <div className="fn-care">
            <div>
              <h3>Watering</h3>
              <p>
                {data.watering?.lastWateredAt
                  ? "Last watered " + dateLabel(data.watering.lastWateredAt)
                  : "No watering logged yet."}
              </p>
              {data.watering?.nextWateringInstruction && (
                <p>{data.watering.nextWateringInstruction}</p>
              )}
            </div>
            <div className="fn-journal-quick-care">
              <QuickCare plant={data} />
              <QuickCare plant={data} kind="FERTILIZE" />
            </div>
          </div>
        </div>
        <AddUpdate id={id} />
      </div>
      <section className="fn-journal">
        <p className="fn-key">Chronology</p>
        <h2>Care history</h2>
        {jobs.length > 0 && (
          <div className="fn-jobs" aria-live="polite">
            {jobs.map((j) => (
              <div key={j.id} className="fn-job" data-job-id={j.id}>
                <div>
                  <strong>
                    {j.status === "FAILED" ? "Update not saved" : "Update pending"}
                  </strong>
                  <p>
                    {j.status === "FAILED"
                      ? "Nothing was added to history. Your inputs are kept for retry."
                      : "Analysis is in progress. History stays unchanged until the update is ready."}
                  </p>
                  {j.status === "FAILED" && (
                    <button
                      className="fn-chip"
                      type="button"
                      onClick={() => actOnJob(j, "retry")}
                      disabled={jobAction !== null}
                    >
                      {jobAction?.id === j.id && jobAction.action === "retry" ? "Retrying…" : "Retry update"}
                    </button>
                  )}
                </div>
                {j.status === "FAILED" && (
                  <button
                    className="fn-dismiss-job"
                    type="button"
                    aria-label="Dismiss failed update"
                    title="Dismiss failed update"
                    onClick={() => actOnJob(j, "dismiss")}
                    disabled={jobAction !== null}
                  >
                    <X aria-hidden="true" size={16} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {data.history.length === 0 ? (
          <p className="fn-hint">No entries yet.</p>
        ) : (
          <ol>
            {data.history.map((h) => {
              const correction = corrections.get(String(h.id));
              return (
              <li key={h.id}>
                <time dateTime={h.createdAt}>{dateLabel(h.createdAt)}</time>
                <div>
                  <p>{h.note || "Photo update"}</p>
                  {correction && <CorrectCare plantId={id} correction={correction} />}
                  {h.photoUrl && (
                    <div className="fn-thumb">
                      <PlantPhoto
                        url={h.photoUrl}
                        alt="Photo saved with this entry"
                      />
                    </div>
                  )}
                  {h.suggestion && <CareSuggestion plantId={id} entry={h} />}
                </div>
              </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}
type FieldNotesSection = "gallery" | "journal" | "reminders" | "add";

function MobileGalleryNav({ section }: { section: FieldNotesSection }) {
  const gallery = section === "gallery";
  return (
    <nav className="fn-gallery-mobile" aria-label="Field Notes navigation">
      <Link
        href="/field-notes"
        aria-current={gallery ? "page" : undefined}
        className={gallery ? "active" : undefined}
      >
        <BookOpen aria-hidden="true" size={19} />
        <span>Gallery</span>
      </Link>
      <Link
        href="/field-notes/reminders"
        aria-label="Reminders"
        aria-current={section === "reminders" ? "page" : undefined}
        className={section === "reminders" ? "active" : undefined}
      >
        <CalendarDays aria-hidden="true" size={19} />
        <span>Reminders</span>
      </Link>
      {section === "gallery" ? (
        <Link href="/field-notes/add">
          <Plus aria-hidden="true" size={19} />
          <span>Add plant</span>
        </Link>
      ) : section === "journal" ? (
        <button
          type="button"
          className="fn-mobile-update"
          aria-controls="fn-update-composer"
          onClick={() => {
            const composer = document.getElementById("fn-update-composer");
            // Focus the region, not a text field: typing is a separate tap on phones.
            composer?.focus({ preventScroll: true });
            composer?.scrollIntoView({ block: "start" });
          }}
        >
          <NotebookPen aria-hidden="true" size={19} />
          <span>Add update</span>
        </button>
      ) : null}
    </nav>
  );
}
const SidebarState = createContext({ collapsed: false, toggle: () => {} });

/** Retain the rail preference while navigating between routes without changing the initial layout. */
export function FieldNotesSidebarState({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <SidebarState.Provider value={{ collapsed, toggle: () => setCollapsed((before) => !before) }}>
      {children}
    </SidebarState.Provider>
  );
}

export function FieldNotes({
  plantId,
  section = plantId ? "journal" : "gallery",
  children,
}: {
  plantId?: number;
  section?: FieldNotesSection;
  children?: ReactNode;
}) {
  const { collapsed, toggle } = useContext(SidebarState);
  const q = useQuery({
    queryKey: catalogKey,
    queryFn: () => call<Specimen[]>(endpoint()),
  });
  return (
    <>
      <div className="fn-shell" data-sidebar-collapsed={collapsed}>
        <aside className="fn-sidebar">
          <button
            type="button"
            className="fn-sidebar-toggle"
            aria-label={collapsed ? "Show sidebar" : "Hide sidebar"}
            aria-expanded={!collapsed}
            aria-controls="fn-sidebar-pane"
            title={collapsed ? "Show sidebar" : "Hide sidebar"}
            onClick={toggle}
          >
            <span className="fn-sidebar-handle" aria-hidden="true">
              {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
            </span>
          </button>
          <div className="fn-brand fn-mobile-brand">
            <Sprout aria-hidden size={27} strokeWidth={1.5} />
            Planted<span>Field Notes</span>
            {section === "gallery" && (
              <Link className="fn-mobile-frame" href="/field-notes/frame" aria-label="Frame mode">
                <ImageIcon size={17} aria-hidden="true" />
              </Link>
            )}
          </div>
          <div className="fn-sidebar-pane" id="fn-sidebar-pane" hidden={collapsed}>
            <Link className="fn-brand" href="/field-notes">
              <Sprout aria-hidden size={27} strokeWidth={1.5} />
              Planted<span>Field Notes</span>
            </Link>
            <nav aria-label="Plant collection">
              <Link
                className={"fn-all " + (section === "gallery" ? "active" : "")}
                href="/field-notes"
                aria-current={section === "gallery" ? "page" : undefined}
              >
                Plant gallery
              </Link>
              <Link
                className={"fn-side-plant fn-side-frame " + (section === "reminders" ? "active" : "")}
                href="/field-notes/reminders"
                aria-label="Reminders"
                aria-current={section === "reminders" ? "page" : undefined}
              >
                <span><CalendarDays size={17} aria-hidden="true" /> Reminders</span>
              </Link>
              <Link className="fn-side-plant fn-side-frame" href="/field-notes/frame" aria-label="Frame mode">
                <span><ImageIcon size={17} aria-hidden="true" /> Frame mode</span>
              </Link>
              <p className="fn-key">Your plants</p>
              {q.data?.map((p) => (
                <Link
                  className={
                    "fn-side-plant " + (p.id === plantId ? "active" : "")
                  }
                  href={"/field-notes/" + p.id}
                  key={p.id}
                  aria-current={p.id === plantId ? "page" : undefined}
                >
                  <span>{plantLabel(p)}</span>
                  <small>{p.location}</small>
                </Link>
              ))}
            </nav>
          </div>
        </aside>
        <main id="journal-content" className="fn-main">
          {children ?? (plantId ? (
            <Detail key={plantId} id={plantId} />
          ) : q.data ? (
            <Gallery plants={q.data} />
          ) : (
            <div role="status">
              {q.isError
                ? "Could not load your gallery."
                : "Loading the gallery…"}{" "}
              {q.isError && (
                <button className="fn-chip" onClick={() => q.refetch()}>
                  Try again
                </button>
              )}
            </div>
          ))}
        </main>
        <div className="fn-mobile-dock">
          <MobileGalleryNav section={section} />
        </div>
      </div>
    </>
  );
}
