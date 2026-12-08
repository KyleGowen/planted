import { describe, expect, it, vi } from "vitest";
import { analyzeFrameThumbnail, frameCropPosition, getFrameObjectPosition } from "./frameCrop";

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
