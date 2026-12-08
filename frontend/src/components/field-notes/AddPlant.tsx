"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, ImagePlus, Sprout } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { call, endpoint, fileIssue, requestId } from "@/lib/fieldNotes";

export function AddPlant() {
  const router = useRouter();
  const query = useQueryClient();
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [species, setSpecies] = useState("");
  const [unknown, setUnknown] = useState(false);
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [speciesStatus, setSpeciesStatus] = useState("");
  const [saveError, setSaveError] = useState("");
  const [identifying, setIdentifying] = useState(false);
  const [saving, setSaving] = useState(false);
  const photoChooser = useRef<HTMLDialogElement>(null);
  const [suggestFromTile, setSuggestFromTile] = useState(false);
  const speciesEdited = useRef(false);
  const identification = useRef<AbortController | null>(null);
  const receipt = useRef<string | null>(null);
  const submitLock = useRef(false);

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  useEffect(() => () => identification.current?.abort(), []);

  function changeDetails() {
    receipt.current = null;
    setSaveError("");
  }

  async function selectPhoto(event: ChangeEvent<HTMLInputElement>, suggest: boolean) {
    const next = event.target.files?.[0];
    event.target.value = "";
    if (!next) return;
    if (photoChooser.current?.open) photoChooser.current.close();
    const issue = fileIssue(next);
    setPhotoError(issue ?? "");
    if (issue) return;

    identification.current?.abort();
    changeDetails();
    setPhoto(next);
    setPreview(URL.createObjectURL(next));
    setIdentifying(false);
    if (!speciesEdited.current) setSpecies("");
    setSpeciesStatus("");
    if (!suggest) return;

    const pending = new AbortController();
    identification.current = pending;
    const body = new FormData();
    body.set("photo", next);
    setIdentifying(true);
    setSpeciesStatus("Looking for a likely species…");
    try {
      const result = await call<{ species?: string; tentative: boolean }>(
        endpoint() + "/identify",
        { method: "POST", body, signal: pending.signal },
      );
      if (pending.signal.aborted) return;
      if (speciesEdited.current) {
        setSpeciesStatus(result.species ? `AI suggestion: ${result.species}.` : "");
      } else if (result.species) {
        setSpecies(result.species);
        setUnknown(false);
        setSpeciesStatus(
          result.tentative
            ? "Tentative match. Check or correct the suggested name before you save."
            : "Suggested from your photo. Check or correct the name before you save.",
        );
      } else {
        setSpeciesStatus("No clear match. Enter the species yourself or leave it unknown.");
      }
    } catch {
      if (!pending.signal.aborted)
        setSpeciesStatus("Photo identification is unavailable. Enter the species or leave it unknown.");
    } finally {
      if (!pending.signal.aborted) setIdentifying(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current || !photo) return;
    if ((!unknown && !species.trim()) || (unknown && !name.trim())) {
      setSaveError(unknown ? "Give this plant a name." : "Enter the species or leave it unknown.");
      return;
    }

    identification.current?.abort();
    setIdentifying(false);
    setSpeciesStatus("");
    submitLock.current = true;
    setSaving(true);
    setSaveError("");
    const body = new FormData();
    body.set("requestId", receipt.current ?? (receipt.current = requestId()));
    body.set("photo", photo);
    body.set("name", name.trim());
    body.set("species", unknown ? "" : species.trim());
    body.set("unknownSpecies", String(unknown));
    body.set("location", location.trim());
    body.set("note", note.trim());
    try {
      const result = await call<{ id: number }>(endpoint(), { method: "POST", body });
      if (!Number.isSafeInteger(result.id) || result.id < 1) throw Error("Missing plant ID.");
      void query.invalidateQueries({ queryKey: ["field-notes", "plants"] });
      router.replace(`/field-notes/${result.id}`);
    } catch {
      setSaveError("The plant couldn’t be saved. Your details are still here; try again.");
      submitLock.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="fn-intake">
      <Link className="fn-intake-back" href="/field-notes"><ArrowLeft size={17} aria-hidden="true" /> All plants</Link>
      <header>
        <p className="fn-key">The collection</p>
        <h1>Add a plant</h1>
        <p>Start its journal with a photo. You choose the final species name.</p>
      </header>
      <form onSubmit={save} aria-busy={saving}>
        <fieldset disabled={saving} className="fn-intake-body">
          <legend className="sr-only">New plant details</legend>
          <section className="fn-intake-photo" aria-labelledby="intake-photo-heading">
            <h2 id="intake-photo-heading">1. Add a photo</h2>
            <button type="button" className="fn-intake-preview"
              aria-label={photo ? "Change plant photo" : "Add plant photo"} aria-haspopup="dialog"
              onClick={() => { setSuggestFromTile(false); photoChooser.current?.showModal(); }}>
              {photo && preview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview} alt="Selected photo of your plant" />
              ) : (
                <span className="fn-intake-preview-empty">
                  <Sprout size={36} strokeWidth={1} aria-hidden="true" />
                  <span>One plant, good light</span>
                  <strong>Add photo</strong>
                </span>
              )}
            </button>
            <dialog ref={photoChooser} className="fn-archive-dialog fn-intake-chooser"
              aria-labelledby="intake-chooser-title">
              <h2 id="intake-chooser-title">{photo ? "Change photo" : "Add a photo"}</h2>
              <label className="fn-intake-check">
                <input type="checkbox" checked={suggestFromTile}
                  aria-describedby="intake-chooser-ai"
                  onChange={(e) => setSuggestFromTile(e.target.checked)} />
                Suggest species with AI
              </label>
              <p id="intake-chooser-ai" className="fn-intake-hint">If checked, this photo is sent to OpenAI to suggest a species.</p>
              <div className="fn-intake-photo-options">
                <label className="fn-intake-button">
                  <input type="file" accept="image/jpeg,image/png" capture="environment"
                    onChange={(e) => void selectPhoto(e, suggestFromTile)} />
                  <Camera size={18} aria-hidden="true" /> Take photo
                </label>
                <label className="fn-intake-button fn-intake-secondary">
                  <input type="file" accept="image/jpeg,image/png"
                    onChange={(e) => void selectPhoto(e, suggestFromTile)} />
                  <ImagePlus size={18} aria-hidden="true" /> Choose photo or file
                </label>
                <button type="button" className="fn-chip fn-intake-cancel" onClick={() => photoChooser.current?.close()}>Cancel</button>
              </div>
            </dialog>
            <p className="fn-intake-hint" id="intake-photo-help">
              JPEG or PNG, up to 8 MB. To suggest a species, Planted sends this photo to OpenAI.
              You can also add it without AI.
            </p>
            <div className="fn-intake-photo-options">
              <label className="fn-intake-button">
                <input type="file" accept="image/jpeg,image/png" onChange={(e) => void selectPhoto(e, true)}
                  aria-describedby="intake-photo-help" />
                <Camera size={18} aria-hidden="true" /> {photo ? "New photo + species suggestion" : "Choose photo + suggest species"}
              </label>
              <label className="fn-intake-button fn-intake-secondary">
                <input type="file" accept="image/jpeg,image/png" onChange={(e) => void selectPhoto(e, false)}
                  aria-describedby="intake-photo-help" />
                <ImagePlus size={18} aria-hidden="true" /> Choose photo without AI
              </label>
            </div>
            {photoError && <p role="alert" className="fn-intake-error">{photoError}</p>}
          </section>
          <section className="fn-intake-details" aria-labelledby="intake-details-heading">
            <h2 id="intake-details-heading">2. Review the details</h2>
            <label htmlFor="intake-species">Species</label>
            <input id="intake-species" value={unknown ? "" : species} maxLength={120}
              disabled={unknown} required={!unknown} placeholder="e.g., Monstera deliciosa"
              aria-describedby="intake-species-status"
              onChange={(e) => { speciesEdited.current = true; changeDetails(); setSpecies(e.target.value); }} />
            <div id="intake-species-status" role="status" className="fn-intake-hint">{speciesStatus}</div>
            <label className="fn-intake-check">
              <input type="checkbox" checked={unknown} onChange={(e) => {
                speciesEdited.current = true; changeDetails(); setUnknown(e.target.checked);
              }} /> Leave species unknown
            </label>
            <label htmlFor="intake-name">Plant name {!unknown && <span>(optional)</span>}</label>
            <input id="intake-name" value={name} maxLength={100} required={unknown}
              placeholder="e.g., Window Monstera"
              onChange={(e) => { changeDetails(); setName(e.target.value); }} />
            <label htmlFor="intake-location">Room or spot <span>(optional)</span></label>
            <input id="intake-location" value={location} maxLength={100} placeholder="e.g., Living room"
              onChange={(e) => { changeDetails(); setLocation(e.target.value); }} />
            <label htmlFor="intake-note">First note <span>(optional)</span></label>
            <textarea id="intake-note" value={note} maxLength={180} rows={2}
              aria-describedby="intake-note-help" placeholder="What would you like to remember?"
              onChange={(e) => { changeDetails(); setNote(e.target.value); }} />
            <p className="fn-intake-hint" id="intake-note-help">Type or use your keyboard’s dictation.</p>
          </section>
        </fieldset>
        <footer className="fn-intake-footer">
          {saveError && <p role="alert" className="fn-intake-error">{saveError}</p>}
          <button type="submit" className="fn-intake-button" disabled={saving || !photo}>
            {saving ? "Adding plant…" : unknown ? "Add plant without a species" : "Confirm & add plant"}
          </button>
          {identifying && <p className="fn-intake-hint">You can enter a name yourself while the suggestion loads.</p>}
        </footer>
      </form>
    </div>
  );
}
