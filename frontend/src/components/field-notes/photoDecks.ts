import { plantLabel, type Specimen } from "@/lib/fieldNotes";
import { plantImageSrc } from "@/lib/plantMediaUrl";

export const FRAME_DURATION_MS = 10 * 60 * 1000;

export type JournalPhoto = {
  photoUrl?: string | null;
  createdAt?: string | null;
};

export type AlbumPhoto = { src: string; date: string | null };

/** Use the single designated current photo in the catalog; no past photos, detail requests or references. */
export function frameSlides(plants: readonly (Specimen & {
  latestPhotoUrl?: string | null;
  latestPhotoAt?: string | null;
})[]) {
  return plants.flatMap((plant) => {
    // A modern response can explicitly rule out an actual photograph. Do not
    // silently show the separate catalog illustration in that case.
    const src = plantImageSrc("latestPhotoUrl" in plant ? plant.latestPhotoUrl : plant.photoUrl);
    return src ? [{
      id: plant.id,
      src,
      name: plantLabel(plant),
      room: plant.location?.trim(),
      date: timestamp(plant.latestPhotoAt) !== null ? plant.latestPhotoAt ?? null : null,
    }] : [];
  });
}

export const advanceFrame = (index: number, count: number) =>
  count > 0 ? (index + 1) % count : 0;

function timestamp(value: string | null | undefined) {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** Normalize duplicate media URLs and preserve the hero as the first photo, whatever its date. */
export function albumPhotos(latest: string | null | undefined, photos: readonly JournalPhoto[]): AlbumPhoto[] {
  const newest = plantImageSrc(latest);
  const ordered = [...photos].sort((a, b) =>
    (timestamp(b.createdAt) ?? Number.MIN_SAFE_INTEGER) - (timestamp(a.createdAt) ?? Number.MIN_SAFE_INTEGER),
  );
  const seen = new Map<string, AlbumPhoto>();
  if (newest) seen.set(newest, { src: newest, date: null });
  for (const photo of ordered) {
    const src = plantImageSrc(photo.photoUrl);
    if (!src) continue;
    const date = timestamp(photo.createdAt) !== null ? photo.createdAt ?? null : null;
    if (!seen.has(src) || (src === newest && !seen.get(src)?.date && date)) {
      seen.set(src, { src, date });
    }
  }
  return [...seen.values()];
}

export function photoDate(date: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(date));
}
