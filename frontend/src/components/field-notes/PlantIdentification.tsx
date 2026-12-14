import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { FieldNotesRequestError, fileIssue, identifyPlant, type PlantIdentification } from "@/lib/fieldNotes";

type PhotoSource = string | Blob | null;

export function usePlantIdentification() {
  const request = useRef<AbortController | null>(null);
  const [identifying, setIdentifying] = useState(false);
  const [result, setResult] = useState<PlantIdentification | null>(null);
  const [error, setError] = useState("");
  const [clues, setClues] = useState("");
  const [detailPhoto, setDetailPhoto] = useState<File | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  function clearResult() {
    request.current?.abort();
    request.current = null;
    setIdentifying(false);
    setResult(null);
    setError("");
  }

  function reset() {
    clearResult();
    setClues("");
    setDetailPhoto(null);
  }

  function selectDetailPhoto(file: File | null) {
    const issue = file ? fileIssue(file) : null;
    if (issue) {
      setError(issue);
      return;
    }
    setError("");
    setDetailPhoto(file);
  }

  async function suggest(primaryPhoto: PhotoSource) {
    const source = primaryPhoto ?? detailPhoto;
    if (!source || request.current) return;
    const pending = new AbortController();
    request.current = pending;
    setIdentifying(true);
    setResult(null);
    setError("");
    try {
      let photo: Blob;
      if (typeof source === "string") {
        const response = await fetch(source, { signal: pending.signal, redirect: "error" });
        if (response.ok) photo = await response.blob();
        else if (detailPhoto) photo = detailPhoto;
        else throw new Error("Saved photo unavailable");
      } else {
        photo = source;
      }
      if (pending.signal.aborted) return;
      if (detailPhoto && fileIssue(photo)) photo = detailPhoto;
      const issue = fileIssue(photo);
      if (issue) {
        setError(issue);
        return;
      }
      const result = await identifyPlant(photo, photo === detailPhoto ? null : detailPhoto, clues, pending.signal);
      if (!pending.signal.aborted) setResult(result);
    } catch (failure) {
      if (pending.signal.aborted) return;
      setError(failure instanceof FieldNotesRequestError && failure.status === 402
        ? "The OpenAI API credit balance is empty. Add credits to resume suggestions."
        : "Couldn’t get suggestions. Try again or enter the identification yourself.");
    } finally {
      if (request.current === pending) {
        request.current = null;
        setIdentifying(false);
      }
    }
  }

  return { clearResult, reset, identifying, result, error, clues, setClues, detailPhoto, selectDetailPhoto, suggest };
}

export function PlantIdSuggestions({ identification, photo, selection, onChoose, disabled }: {
  identification: ReturnType<typeof usePlantIdentification>;
  photo: PhotoSource;
  selection: string;
  onChoose: (name: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const { identifying, result, error, clues, setClues, detailPhoto, selectDetailPhoto, suggest } = identification;
  const blocked = disabled || identifying;
  const photoTip = result?.nextPhoto ?? (result?.tentative ? "Try a sharp close-up of a leaf and where it joins the stem." : null);

  function attach(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) selectDetailPhoto(file);
  }

  return (
    <div className="fn-identification">
      <details>
        <summary>Add clues or another photo</summary>
        <label htmlFor={id + "-clues"}>Identification clues</label>
        <textarea id={id + "-clues"} value={clues} maxLength={300} rows={2} disabled={blocked}
          placeholder="e.g., Thick, spotted leaves. Bought as a houseplant in California."
          onChange={event => setClues(event.target.value)} />
        <p className="fn-hint">Describe leaf shape, flowers, where it grows, or a possible name from the tag.</p>
        <p className="fn-hint">{photo
          ? "For a second view, photograph a leaf, flower, or where the leaf joins the stem."
          : "Add a clear photo showing one plant."}</p>
        <div className="fn-identification-actions">
          <label className="fn-chip fn-file">
            <input type="file" accept="image/jpeg,image/png" capture="environment" disabled={blocked} onChange={attach} />
            Take photo
          </label>
          <label className="fn-chip fn-file">
            <input type="file" accept="image/jpeg,image/png" disabled={blocked} onChange={attach} />
            Choose photo
          </label>
          {detailPhoto && <button type="button" className="fn-chip" disabled={blocked}
            onClick={() => selectDetailPhoto(null)}>Remove photo</button>}
        </div>
        {detailPhoto && <p className="fn-hint fn-identification-filename">{detailPhoto.name}</p>}
      </details>
      <button type="button" className="fn-chip" disabled={blocked || (!photo && !detailPhoto)}
        aria-describedby={id + "-disclosure"} onClick={() => void suggest(photo)}>
        {result ? "Try identification again" : "Suggest species from photo"}
      </button>
      <p className="fn-hint" id={id + "-disclosure"}>Sends the photo and any clues or extra photo you add to OpenAI.</p>
      {error && <p className="fn-error" role="alert">{error}</p>}
      {(identifying || result) && (
        <p className="fn-status" role="status">{identifying
          ? "Looking for possible matches…"
          : result?.candidates.length
            ? result.tentative ? "Possible matches · identification is uncertain" : "Likely match"
            : "No reliable match from the evidence so far."}</p>
      )}
      {Boolean(result?.candidates.length) && (
        <ol className="fn-identification-candidates" aria-label="Suggested plant identifications">
          {result?.candidates.map(candidate => (
            <li key={candidate.name}>
              <div>
                <strong>{candidate.name}</strong>
                <span className="fn-identification-rank">{candidate.rank.toLowerCase()}</span>
              </div>
              <p>{candidate.distinguishingFeature}</p>
              <button type="button" className="fn-chip" disabled={disabled || selection === candidate.name}
                aria-label={"Use " + candidate.name} onClick={() => onChoose(candidate.name)}>
                {selection === candidate.name ? "Selected" : "Use suggestion"}
              </button>
            </li>
          ))}
        </ol>
      )}
      {photoTip && <p className="fn-identification-tip"><strong>Next photo</strong> {photoTip}</p>}
    </div>
  );
}
