import { describe, expect, it, vi } from "vitest";
import {
  analyzeFrameThumbnail, calculateFramePhotoLayout, frameCropPosition,
  getFrameObjectPosition, getFramePhotoLayout, pairedColumnShare, type FramePhotoLayout,
} from "./frameCrop";

function thumbnail(width: number, height: number, colorAt: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data.set(colorAt((x + 0.5) / width, (y + 0.5) / height), (y * width + x) * 4);
  }
  return data;
}

function plant(x: number, y: number, orientation: "left" | "right" | "top" | "bottom") {
  const [dx, dy] = orientation === "left" ? [x - 0.18, y - 0.52] :
    orientation === "right" ? [x - 0.82, y - 0.52] :
    orientation === "top" ? [x - 0.52, y - 0.16] : [x - 0.52, y - 0.82];
  if (Math.abs(dx) < 0.13 && dy > 0.06 && dy < 0.16) return [160, 108, 79, 255]; // Terracotta pot.
  if (Math.abs(dx) < 0.015 && dy > -0.14 && dy < 0.12) return [43, 85, 36, 255];
  if (Math.hypot((dx + 0.065) / 0.11, (dy + 0.03) / 0.06) < 1) return [55, 118, 51, 255];
  if (Math.hypot((dx - 0.073) / 0.1, (dy + 0.09) / 0.07) < 1) return [64, 129, 59, 255];
  if (Math.hypot(dx / 0.047, (dy + 0.13) / 0.069) < 1) return [43, 92, 44, 255];
  return [214, 203, 181, 255];
}

describe("subject-aware frame crop", () => {
  it.each(["left", "right"] as const)("keeps a strongly off-center %s plant when cropping landscape to portrait", (side) => {
    const saliency = analyzeFrameThumbnail(thumbnail(64, 34, (x, y) => plant(x, y, side)), 64, 34);
    const position = frameCropPosition(saliency, 1600, 900, 450, 800);
    expect(saliency).not.toBeNull();
    expect(position.y).toBe(0.5);
    expect(side === "left" ? position.x : 1 - position.x).toBeLessThan(0.20);
    const visible = (450 / 800) / (1600 / 900);
    const start = (1 - visible) * position.x;
    expect(start).toBeLessThan(side === "left" ? 0.18 : 0.82);
    expect(start + visible).toBeGreaterThan(side === "left" ? 0.18 : 0.82);
  });

  it.each(["top", "bottom"] as const)("keeps a strongly off-center %s plant when cropping portrait to landscape", (side) => {
    const saliency = analyzeFrameThumbnail(thumbnail(34, 64, (x, y) => plant(x, y, side)), 34, 64);
    const position = frameCropPosition(saliency, 900, 1600, 1800, 1000);
    expect(position.x).toBe(0.5);
    expect(side === "top" ? position.y : 1 - position.y).toBeLessThan(0.20);
    const visible = (900 / 1600) / (1800 / 1000);
    const start = (1 - visible) * position.y;
    expect(start).toBeLessThan(side === "top" ? 0.16 : 0.82);
    expect(start + visible).toBeGreaterThan(side === "top" ? 0.16 : 0.82);
  });

  it("uses contrast for non-green subjects and favors foliage over a bright flat background", () => {
    const generic = analyzeFrameThumbnail(thumbnail(64, 32, (x, y) =>
      x > 0.70 && x < 0.93 && y > 0.22 && y < 0.76 ? [104, 49, 88, 255] : [187, 178, 170, 255]), 64, 32);
    expect(frameCropPosition(generic, 1400, 700, 400, 800).x).toBeGreaterThan(0.80);
    const daylight = analyzeFrameThumbnail(thumbnail(64, 32, (x, y) =>
      x > 0.65 && y > 0.10 && y < 0.85 ? [253, 244, 222, 255] : plant(x, y, "left")), 64, 32);
    expect(frameCropPosition(daylight, 1400, 700, 400, 800).x).toBeLessThan(0.25);
  });

  it("falls back to center for uniform, empty, or invalid inputs", () => {
    expect(analyzeFrameThumbnail(thumbnail(32, 64, () => [44, 112, 37, 255]), 32, 64)).toBeNull();
    expect(analyzeFrameThumbnail(new Uint8ClampedArray(0), 32, 64)).toBeNull();
    expect(analyzeFrameThumbnail(new Uint8ClampedArray(512 * 512 * 4), 512, 512)).toBeNull();
    expect(frameCropPosition(null, 1400, 700, 400, 800)).toEqual({ x: 0.5, y: 0.5 });
  });

  it("analyzes a bounded thumbnail once for rotation and safely handles blocked canvas reads", () => {
    const drawImage = vi.fn(), getImageData = vi.fn(() => ({ data: thumbnail(64, 32, (x, y) => plant(x, y, "left")) }));
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage, getImageData }) };
    const image = {
      naturalWidth: 6000, naturalHeight: 3000, currentSrc: "/images/plant.jpeg",
      ownerDocument: { createElement: vi.fn(() => canvas) },
    } as unknown as HTMLImageElement;
    const position = getFrameObjectPosition(image, 400, 850);
    expect(Number(position.split("%")[0])).toBeLessThan(20);
    expect(getFrameObjectPosition(image, 850, 400)).toMatch(/^[\d.]+% [\d.]+%$/);
    expect([canvas.width, canvas.height]).toEqual([64, 32]);
    expect(drawImage).toHaveBeenCalledTimes(1);
    getImageData.mockImplementationOnce(() => { throw new Error("Unreadable canvas"); });
    Object.defineProperty(image, "currentSrc", { value: "/images/different.jpeg" });
    expect(getFrameObjectPosition(image, 400, 850)).toBe("50% 50%");
    expect(drawImage).toHaveBeenCalledTimes(2);
  });
});

function visibleSpan(layout: FramePhotoLayout, sourceWidth: number, sourceHeight: number, axis: "x" | "y") {
  const scaled = Math.max(layout.width / sourceWidth, layout.height / sourceHeight);
  const source = axis === "x" ? sourceWidth : sourceHeight;
  const aperture = axis === "x" ? layout.width : layout.height;
  const fraction = aperture / scaled / source;
  const position = parseFloat(layout.objectPosition.split(" ")[axis === "x" ? 0 : 1]) / 100;
  const start = (1 - fraction) * position;
  return [start, start + fraction];
}

describe("conservative foliage-first frame photography", () => {
  it.each(["top", "bottom", "left", "right"] as const)("keeps the full %s foliage envelope while limiting zoom", (side) => {
    const vertical = side === "top" || side === "bottom";
    const sampleW = vertical ? 34 : 64, sampleH = vertical ? 64 : 34;
    const sourceW = vertical ? 900 : 1600, sourceH = vertical ? 1600 : 900;
    const viewW = vertical ? 1600 : 450, viewH = vertical ? 900 : 800;
    const saliency = analyzeFrameThumbnail(thumbnail(sampleW, sampleH, (x, y) => plant(x, y, side)), sampleW, sampleH);
    const aperture = calculateFramePhotoLayout(saliency, sourceW, sourceH, viewW, viewH);
    const axis = vertical ? "y" : "x";
    const canopy = saliency?.foliage?.[axis];
    expect(canopy).toBeDefined();
    const [start, end] = visibleSpan(aperture, sourceW, sourceH, axis);
    expect(start).toBeLessThanOrEqual(canopy![0] + 0.001);
    expect(end).toBeGreaterThanOrEqual(canopy![1] - 0.001);
    expect(end - start).toBeGreaterThanOrEqual(0.859);
    expect(end - start).toBeLessThan(0.96); // Still crops modestly when safe.
    expect(aperture.width).toBeLessThanOrEqual(viewW);
    expect(aperture.height).toBeLessThanOrEqual(viewH);
  });

  it("prioritizes foliage above a large high-contrast pot", () => {
    const portrait = thumbnail(36, 64, (x, y) => {
      if ((x - 0.5) ** 2 / 0.24 ** 2 + (y - 0.12) ** 2 / 0.076 ** 2 < 1) return [118, 136, 112, 255];
      if (y > 0.56 && x > 0.12 && x < 0.88) return [25, 17, 14, 255];
      if (y < 0.65 && Math.abs(x - 0.5) < 0.04) return [147, 104, 58, 255];
      return [210, 200, 183, 255];
    });
    const saliency = analyzeFrameThumbnail(portrait, 36, 64);
    expect(saliency?.foliage?.y[0]).toBe(0);
    const old = frameCropPosition(saliency, 900, 1600, 1600, 900);
    expect(old.y).toBeGreaterThan(0.5); // The old close crop follows the pot.
    const aperture = calculateFramePhotoLayout(saliency, 900, 1600, 1600, 900);
    const [top, bottom] = visibleSpan(aperture, 900, 1600, "y");
    expect(top).toBe(0);
    expect(bottom).toBeGreaterThanOrEqual(0.859);
    const cover = calculateFramePhotoLayout(saliency, 900, 1600, 1600, 900, true);
    expect([cover.width, cover.height]).toEqual([1600, 900]);
    const [coverTop, coverBottom] = visibleSpan(cover, 900, 1600, "y");
    expect(coverTop).toBe(0);
    expect(coverBottom).toBeGreaterThan(0.20); // Include the leaves, despite the dark pot.

  });

  it("keeps the whole original when leaves extend to both edges", () => {
    const bothEdges = thumbnail(64, 36, (x, y) => y > 0.29 && y < 0.63 && (x < 0.15 || x > 0.85)
      ? [51, 128, 54, 255] : [205, 197, 185, 255]);
    const saliency = analyzeFrameThumbnail(bothEdges, 64, 36);
    expect(saliency?.foliage?.x).toEqual([0, 1]);
    expect(calculateFramePhotoLayout(saliency, 1600, 900, 450, 800)).toEqual({
      width: 450, height: 253.125, objectPosition: "50% 50%",
    });
  });

  it("does not zoom into a stick and pot, an indistinct subject, or a blank original", () => {
    const stick = thumbnail(36, 64, (x, y) => {
      if (y > 0.60 && x > 0.1 && x < 0.9) return [86, 47, 34, 255];
      if (x > 0.48 && x < 0.5 && y > 0.32 && y < 0.66) return [67, 114, 46, 255];
      return [187, 178, 170, 255];
    });
    const saliency = analyzeFrameThumbnail(stick, 36, 64);
    expect(saliency?.foliage).toBeUndefined();
    for (const weak of [saliency, null]) {
      expect(calculateFramePhotoLayout(weak, 900, 1600, 1600, 900)).toEqual({
        width: 506.25, height: 900, objectPosition: "50% 50%",
      });
    }
  });

  it("does not enlarge a matching aspect ratio and computes both layouts from a single thumbnail", () => {
    const getImageData = vi.fn(() => ({ data: thumbnail(64, 36, (x, y) => plant(x, y, "right")) }));
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: vi.fn(), getImageData }) };
    const image = {
      naturalWidth: 1600, naturalHeight: 900, currentSrc: "/images/same.jpeg",
      ownerDocument: { createElement: () => canvas },
    } as unknown as HTMLImageElement;
    expect(getFramePhotoLayout(image, 1600, 900)).toEqual({ width: 1600, height: 900, objectPosition: "50% 50%" });
    const rotate = getFramePhotoLayout(image, 450, 800);
    expect(rotate).toMatchObject({ width: 450 });
    expect(rotate.height).toBeGreaterThan(253);
    expect(getImageData).toHaveBeenCalledTimes(1);
  });
});

it("lets portraits of different widths share the full frame without an extreme split", () => {
  expect(pairedColumnShare(0.75, 0.75)).toBe(0.5);
  expect(pairedColumnShare(0.63, 0.77)).toBeCloseTo(0.45);
  expect(pairedColumnShare(0.40, 0.95)).toBe(0.42);
});
