export interface Specimen {
  id: number;
  name: string | null;
  location?: string | null;
  species?: string | null;
  genus?: string | null;
  photoUrl?: string | null;
  latestPhotoUrl?: string | null;
  latestPhotoAt?: string | null;
}
export interface Job {
  id: string;
  status: "PENDING" | "RUNNING" | "FAILED" | "SAVED";
  attempts: number;
}
export interface JournalEntry {
  id: number | string;
  note?: string | null;
  photoUrl?: string | null;
  createdAt: string;
  suggestion?: string | null;
  suggestionId?: string | null;
  suggestionKind?: "SOIL" | "LIGHT" | "GENERAL" | null;
  suggestionAction?: "SCHEDULED" | "DISMISSED" | null;
}
export interface CareCorrection {
  entryId: string;
  operationId: string;
  legacyWater: boolean;
}
export interface PlantJournal extends Specimen {
  description?: string | null;
  history: JournalEntry[];
  photos?: { photoUrl: string; createdAt: string }[];
  updates: Job[];
  careReminderDue: boolean;
  careCorrections?: CareCorrection[];
  watering: {
    lastWateredAt?: string | null;
    nextWateringInstruction?: string | null;
    nextWateringAt?: string | null;
  };
}
export const plantLabel = (plant: Specimen) =>
  plant.name || plant.species || "Unnamed plant";
export function matchesPlant(plant: Specimen, search: string) {
  const text = [plant.name, plant.location, plant.genus, plant.species]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase();
  return search
    .toLocaleLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
/** randomUUID() is unavailable on ordinary home-network HTTP; getRandomValues is not. */
export function requestId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const endpoint = (id?: number) =>
  "/api/field-notes/plants" + (id === undefined ? "" : `/${id}`);

export class FieldNotesRequestError extends Error {
  constructor(readonly status: number) {
    super(`Request failed (${status})`);
  }
}

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { cache: "no-store", ...init });
  if (!res.ok) throw new FieldNotesRequestError(res.status);
  if (res.status === 204) return undefined as T;
  const txt = await res.text();
  return (txt ? JSON.parse(txt) : undefined) as T;
}
export interface PlantCandidate {
  name: string;
  rank: "SPECIES" | "GENUS" | "FAMILY";
  distinguishingFeature: string;
}
export interface PlantIdentification {
  candidates: PlantCandidate[];
  tentative: boolean;
  nextPhoto?: string | null;
}
export function identifyPlant(photo: Blob, detailPhoto: File | null, clues: string, signal: AbortSignal) {
  const body = new FormData();
  body.set("photo", photo);
  if (detailPhoto) body.set("detailPhoto", detailPhoto);
  if (clues.trim()) body.set("clues", clues.trim());
  return call<PlantIdentification>(endpoint() + "/identify", { method: "POST", body, signal });
}
export function fileIssue(file: Blob): string | null {
  if (!["image/jpeg", "image/png"].includes(file.type))
    return "Choose a JPEG or PNG photo.";
  if (file.size > 8 * 1024 * 1024) return "Choose a photo smaller than 8 MB.";
  return null;
}
