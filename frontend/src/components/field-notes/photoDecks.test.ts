import { describe, expect, it } from "vitest";
import { advanceFrame, albumPhotos, frameSlides, FRAME_DURATION_MS } from "./photoDecks";

describe("Window Light photo deck", () => {
  it("uses one latest catalog image per plant and skips missing photos", () => {
    expect(frameSlides([
      { id: 1, name: "Fern", location: "Bedroom", photoUrl: "http://old-device:8080/images/current.png" },
      { id: 2, name: "Orchid", photoUrl: "  " },
      { id: 3, name: null, species: "Pothos", photoUrl: "/images/pothos.jpg" },
    ])).toEqual([
      { id: 1, name: "Fern", room: "Bedroom", src: "/images/current.png", date: null },
      { id: 3, name: "Pothos", room: undefined, src: "/images/pothos.jpg", date: null },
    ]);
  });

  it("uses the latest actual photo and does not fall back when none exists", () => {
    expect(frameSlides([
      { id: 1, name: "Fern", location: "Bedroom", photoUrl: "/images/ill.png", latestPhotoUrl: "/images/actual.jpg", latestPhotoAt: "2026-12-01T19:00:00Z" },
      { id: 2, name: "Orchid", photoUrl: "/images/ill.png", latestPhotoUrl: null },
    ])).toEqual([
      { id: 1, name: "Fern", room: "Bedroom", src: "/images/actual.jpg", date: "2026-12-01T19:00:00Z" },
    ]);
  });

  it("uses ten minutes and wraps around after the last plant", () => {
    expect(FRAME_DURATION_MS).toBe(600_000);
    expect(advanceFrame(0, 3)).toBe(1);
    expect(advanceFrame(2, 3)).toBe(0);
    expect(advanceFrame(5, 0)).toBe(0);
  });
});

describe("historical photo deck", () => {
  it("keeps the current photo first, deduplicates normalized URLs and orders historical dates", () => {
    expect(albumPhotos("/images/latest.jpg", [
      { photoUrl: "/images/first.jpg", createdAt: "2026-12-01T19:00:00Z" },
      { photoUrl: "/images/second.jpg", createdAt: "2026-12-03T19:00:00Z" },
      { photoUrl: "/images/first.jpg", createdAt: "2026-11-06T19:00:00Z" },
      { photoUrl: "http://old-device:8080/images/latest.jpg", createdAt: "2026-11-07T19:00:00Z" },
      { photoUrl: null, createdAt: "2026-12-05T19:00:00Z" },
      { photoUrl: "/images/no-date.jpg", createdAt: "unknown" },
    ])).toEqual([
      { src: "/images/latest.jpg", date: "2026-11-07T19:00:00Z" },
      { src: "/images/second.jpg", date: "2026-12-03T19:00:00Z" },
      { src: "/images/first.jpg", date: "2026-12-01T19:00:00Z" },
      { src: "/images/no-date.jpg", date: null },
    ]);
  });

  it("still offers historical images when no current photo exists", () => {
    expect(albumPhotos(null, [{ photoUrl: "/images/older.jpg" }])).toEqual([{ src: "/images/older.jpg", date: null }]);
  });
});
