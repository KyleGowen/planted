/** Analyze one small, local thumbnail; the original photo and all storage stay untouched. */
const MAX_EDGE = 64;
const CENTER = "50% 50%";
const clamp = (value: number) => Math.max(0, Math.min(1, value));

export type FrameSaliency = Readonly<{ columns: Float64Array; rows: Float64Array }>;

const sortedMedian = (values: number[]) => {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length ? (values[middle] + values[(values.length - 1) >> 1]) / 2 : 0.5;
};

/**
 * Accumulate visual weight per row and column. Colors unlike the image border,
 * coherent texture, and foliage hues get more weight than flat backgrounds.
 * Low-information images return null rather than inventing a location.
 */
export function analyzeFrameThumbnail(
  rgba: ArrayLike<number>, width: number, height: number,
): FrameSaliency | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > MAX_EDGE || height > MAX_EDGE || rgba.length < width * height * 4) return null;

  const size = width * height;
  const border = [[], [], []] as number[][];
  const histogram = new Uint16Array(512);
  const bins = new Uint16Array(size);
  let modeCount = 0;
  let opacityMin = 255;
  let opacityMax = 0;
  for (let i = 0; i < size; i++) {
    const p = i * 4;
    const alpha = rgba[p + 3];
    opacityMin = Math.min(opacityMin, alpha);
    opacityMax = Math.max(opacityMax, alpha);
    if (alpha < 32) continue;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const bin = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    bins[i] = bin;
    modeCount = Math.max(modeCount, ++histogram[bin]);
    const x = i % width, y = Math.floor(i / width);
    if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
      border[0].push(r / 255);
      border[1].push(g / 255);
      border[2].push(b / 255);
    }
  }
  if (!modeCount) return null;
  const [backR, backG, backB] = border.map(sortedMedian);
  const useAlpha = opacityMax - opacityMin >= 100;
  const weights = new Float32Array(size);
  let colorSignal = 0;
  const distance = (x: number, y: number, z: number) =>
    (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) + (Math.abs(x) + Math.abs(y) + Math.abs(z)) / 3) / 2;
  function contrast(p: number, q: number) {
    return distance(rgba[p] - rgba[q], rgba[p + 1] - rgba[q + 1], rgba[p + 2] - rgba[q + 2]) / 255;
  }
  for (let i = 0; i < size; i++) {
    const p = i * 4, x = i % width, y = Math.floor(i / width);
    const alpha = rgba[p + 3] / 255;
    if (alpha < 0.125) continue;
    const r = rgba[p] / 255, g = rgba[p + 1] / 255, b = rgba[p + 2] / 255;
    const bgDistance = distance(r - backR, g - backG, b - backB);
    const local = (
      (x > 0 ? contrast(p, p - 4) : 0) + (x + 1 < width ? contrast(p, p + 4) : 0) +
      (y > 0 ? contrast(p, p - width * 4) : 0) + (y + 1 < height ? contrast(p, p + width * 4) : 0)
    ) / 4;
    colorSignal = Math.max(colorSignal, bgDistance, local);
    const color = clamp((bgDistance - 0.035) / 0.3);
    const texture = clamp((local - 0.022) / 0.22);
    const rarity = 1 - Math.sqrt(histogram[bins[i]] / modeCount);
    const foliage = clamp((g - r - 0.014) / 0.17) * clamp((g - b + 0.035) / 0.14);
    const generic = color * (0.24 + 0.30 * rarity) + 0.30 * texture;
    weights[i] = alpha * (generic + 1.45 * foliage * Math.max(color, texture * 0.62) + (useAlpha ? 0.36 : 0));
  }
  if (!useAlpha && colorSignal < 0.045) return null;

  // Discount the image-wide baseline and soften isolated pixel noise. Coherent
  // areas (leaf clusters, stems, flowers, pots) then fill a contiguous crop.
  const ordered = weights.slice().sort();
  const floor = Math.max(0.045, ordered[Math.floor(size / 2)] * 0.90);
  const columns = new Float64Array(width), rows = new Float64Array(height);
  let total = 0;
  for (let i = 0; i < size; i++) {
    const x = i % width, y = Math.floor(i / width);
    const adjacent = [
      x > 0 ? weights[i - 1] : weights[i], x + 1 < width ? weights[i + 1] : weights[i],
      y > 0 ? weights[i - width] : weights[i], y + 1 < height ? weights[i + width] : weights[i],
    ];
    const smooth = 0.62 * weights[i] + 0.095 * (adjacent[0] + adjacent[1] + adjacent[2] + adjacent[3]);
    const weight = Math.max(0, smooth - floor);
    columns[x] += weight;
    rows[y] += weight;
    total += weight;
  }
  return total > size * 0.012 ? { columns, rows } : null;
}

/** Find a contiguous window that keeps the most salience, with breathing room at its edges. */
function cropAxis(weights: Float64Array, visibleFraction: number): number {
  if (visibleFraction >= 0.999 || weights.length < 2) return 0.5;
  const length = weights.length;
  const sums = new Float64Array(length + 1);
  for (let i = 0; i < length; i++) sums[i + 1] = sums[i] + weights[i];
  const total = sums[length];
  if (total <= 0) return 0.5;
  function prefix(at: number) {
    if (at <= 0) return 0;
    if (at >= length) return total;
    const segment = Math.floor(at);
    return sums[segment] + (at - segment) * weights[segment];
  }
  // Weighted median is less sensitive than a centroid to a distant bright edge.
  let middleBin = 0;
  while (middleBin < length - 1 && sums[middleBin + 1] < total * 0.5) middleBin++;
  const median = middleBin + (weights[middleBin] > 0 ? (total * 0.5 - sums[middleBin]) / weights[middleBin] : 0.5);
  const visible = visibleFraction * length, overflow = length - visible;
  const desired = clamp((median - visible / 2) / overflow);
  const inset = visible * 0.10;
  function score(alignment: number) {
    const from = alignment * overflow, to = from + visible;
    const retained = (prefix(to) - prefix(from)) / total;
    const awayFromEdges = (prefix(to - inset) - prefix(from + inset)) / total;
    return retained + 0.13 * awayFromEdges - 0.026 * Math.abs(alignment - desired) - 0.006 * Math.abs(alignment - 0.5);
  }
  let best = 0.5, bestScore = score(best);
  function consider(alignment: number) {
    const candidate = score(alignment);
    if (candidate > bestScore) { bestScore = candidate; best = alignment; }
  }
  consider(desired);
  for (let i = 0; i <= 64; i++) consider(i / 64);
  return best;
}

/** Return normalized CSS object-position fractions, not source-image coordinates. */
export function frameCropPosition(
  saliency: FrameSaliency | null, sourceWidth: number, sourceHeight: number,
  viewportWidth: number, viewportHeight: number,
): { x: number; y: number } {
  if (!saliency || ![sourceWidth, sourceHeight, viewportWidth, viewportHeight].every((n) => n > 0 && Number.isFinite(n))) return { x: 0.5, y: 0.5 };
  const source = sourceWidth / sourceHeight, viewport = viewportWidth / viewportHeight;
  return {
    x: cropAxis(saliency.columns, Math.min(1, viewport / source)),
    y: cropAxis(saliency.rows, Math.min(1, source / viewport)),
  };
}

const cache = new WeakMap<HTMLImageElement, { source: string; width: number; height: number; saliency: FrameSaliency | null }>();

/** Call when the current image loads or the viewport resizes, with object-fit: cover. */
export function getFrameObjectPosition(image: HTMLImageElement, viewportWidth: number, viewportHeight: number): string {
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height || !viewportWidth || !viewportHeight) return CENTER;
  const source = image.currentSrc || image.src;
  let item = cache.get(image);
  if (!item || item.source !== source || item.width !== width || item.height !== height) {
    let saliency = null;
    try {
      const canvas = image.ownerDocument.createElement("canvas");
      const scale = MAX_EDGE / Math.max(width, height);
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      if (context) {
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        saliency = analyzeFrameThumbnail(data, canvas.width, canvas.height);
      }
    } catch {
      // Browser can display an image that it does not permit reading (e.g. cross-origin).
    }
    item = { source, width, height, saliency };
    cache.set(image, item);
  }
  const { x, y } = frameCropPosition(item.saliency, width, height, viewportWidth, viewportHeight);
  return `${Math.round(x * 1000) / 10}% ${Math.round(y * 1000) / 10}%`;
}
