/** Analyze one small, local thumbnail; the original photo and all storage stay untouched. */
const MAX_EDGE = 64;
const CENTER = "50% 50%";
const MIN_VISIBLE_FRACTION = 0.86;
const FOLIAGE_MARGIN = 0.07;
const clamp = (value: number) => Math.max(0, Math.min(1, value));

type Span = readonly [start: number, end: number];
type FoliageEnvelope = Readonly<{
  x: Span; y: Span;
  columns: Float64Array; rows: Float64Array;
}>;
export type FrameSaliency = Readonly<{ columns: Float64Array; rows: Float64Array; foliage?: FoliageEnvelope }>;
export type FramePhotoLayout = Readonly<{ width: number; height: number; objectPosition: string }>;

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
  const leaves = new Uint8Array(size);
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
    // Include shaded and yellow-green leaf tips, provided coherent neighbors
    // support them later. Brown pots and soil do not set the foliage bounds.
    if (alpha >= 0.45 && g - r >= 0.020 && g - b >= 0.011 && (bgDistance >= 0.06 || useAlpha)) leaves[i] = 1;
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
  if (total <= size * 0.012) return null;
  const foliage = foliageEnvelope(leaves, width, height);
  return foliage ? { columns, rows, foliage } : { columns, rows };
}

function foliageEnvelope(mask: Uint8Array, width: number, height: number): FoliageEnvelope | undefined {
  let minX = width, minY = height, maxX = -1, maxY = -1, coherent = 0;
  const columns = new Float64Array(width), rows = new Float64Array(height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const n = y * width + x;
    if (!mask[n]) continue;
    // A stem or stray pixel is not enough to trust a crop. Include faint
    // tips near other leaf pixels in the estimate, not just dense centers.
    let neighbors = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
      neighbors += mask[(y + dy) * width + x + dx];
    }
    if (neighbors < 1) continue;
    if (neighbors >= 3) coherent++;
    const weight = neighbors >= 3 ? 1 : 0.45;
    columns[x] += weight;
    rows[y] += weight;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (coherent < Math.max(8, width * height * 0.012) ||
      coherent > width * height * 0.68 ||
      maxX - minX + 1 < width * 0.085 || maxY - minY + 1 < height * 0.085) return undefined;
  return {
    columns: columns.map(Math.sqrt), rows: rows.map(Math.sqrt),
    x: [clamp(minX / width - FOLIAGE_MARGIN), clamp((maxX + 1) / width + FOLIAGE_MARGIN)],
    y: [clamp(minY / height - FOLIAGE_MARGIN), clamp((maxY + 1) / height + FOLIAGE_MARGIN)],
  };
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

const cssPosition = ({ x, y }: { x: number; y: number }) =>
  `${Math.round(x * 1000) / 10}% ${Math.round(y * 1000) / 10}%`;

/** Split wide frames by the two natural ratios so a skinny portrait doesn't have
 *  to stretch to half the screen, but keep the seam near the middle. */
export function pairedColumnShare(left: number, right: number): number {
  if (![left, right].every(value => value > 0 && Number.isFinite(value))) return 0.5;
  return Math.min(0.58, Math.max(0.42, left / (left + right)));
}

function foliageCoverPosition(
  saliency: FrameSaliency | null, sourceWidth: number, sourceHeight: number,
  viewportWidth: number, viewportHeight: number,
) {
  if (!saliency?.foliage) {
    return frameCropPosition(saliency, sourceWidth, sourceHeight, viewportWidth, viewportHeight);
  }
  const source = sourceWidth / sourceHeight, viewport = viewportWidth / viewportHeight;
  const trimWidth = viewport < source;
  const visible = Math.min(viewport / source, source / viewport);
  const overflow = 1 - visible;
  if (overflow < 0.001) return { x: 0.5, y: 0.5 };
  const foliage = saliency.foliage;
  const [first, last] = trimWidth ? foliage.x : foliage.y;
  const weights = trimWidth ? foliage.columns : foliage.rows;
  const preferred = cropAxis(weights, visible) * overflow;
  // If the foliage plus its margin fits, don't cut any of it. Otherwise the
  // best-scoring window preserves the most leafy area (not a prominent pot).
  const start = last - first <= visible
    ? Math.min(Math.min(overflow, first), Math.max(Math.max(0, last - visible), preferred))
    : preferred;
  return trimWidth ? { x: start / overflow, y: 0.5 } : { x: 0.5, y: start / overflow };
}

/** Choose a foreground aperture. Unlike full bleed, this can keep the entire photo in view. */
export function calculateFramePhotoLayout(
  saliency: FrameSaliency | null, sourceWidth: number, sourceHeight: number,
  viewportWidth: number, viewportHeight: number, fill = false,
): FramePhotoLayout {
  if (![sourceWidth, sourceHeight, viewportWidth, viewportHeight].every((n) => n > 0 && Number.isFinite(n))) {
    return { width: 0, height: 0, objectPosition: CENTER };
  }
  if (fill) return {
    width: viewportWidth,
    height: viewportHeight,
    objectPosition: cssPosition(foliageCoverPosition(saliency, sourceWidth, sourceHeight, viewportWidth, viewportHeight)),
  };
  const containScale = Math.min(viewportWidth / sourceWidth, viewportHeight / sourceHeight);
  const width = Math.min(viewportWidth, sourceWidth * containScale);
  const height = Math.min(viewportHeight, sourceHeight * containScale);
  const contained = { width, height, objectPosition: CENTER };
  // When color/shape evidence is inconclusive (e.g. red foliage, a bare stick,
  // or an image the browser cannot read), keep the entire source photograph.
  if (!saliency?.foliage) return contained;
  const trimWidth = viewportWidth / viewportHeight < sourceWidth / sourceHeight;
  const [first, last] = trimWidth ? saliency.foliage.x : saliency.foliage.y;
  const availableFraction = trimWidth ? height / viewportHeight : width / viewportWidth;
  const visible = Math.max(availableFraction, MIN_VISIBLE_FRACTION, last - first);
  if (visible > 0.995) return contained;

  const overflow = 1 - visible;
  const preferred = cropAxis(trimWidth ? saliency.columns : saliency.rows, visible) * overflow;
  // Do not let contrast from a pot, soil or room detail outweigh a crop that
  // actually keeps both ends of the foliage envelope within the aperture.
  const start = Math.min(Math.min(overflow, first), Math.max(Math.max(0, last - visible), preferred));
  const position = start / overflow;
  return trimWidth ? {
    width,
    height: Math.min(viewportHeight, height / visible),
    objectPosition: cssPosition({ x: position, y: 0.5 }),
  } : {
    width: Math.min(viewportWidth, width / visible),
    height,
    objectPosition: cssPosition({ x: 0.5, y: position }),
  };
}

const cache = new WeakMap<HTMLImageElement, { source: string; width: number; height: number; saliency: FrameSaliency | null }>();

function inspectPhoto(image: HTMLImageElement): FrameSaliency | null {
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height) return null;
  const source = image.currentSrc || image.src;
  const known = cache.get(image);
  if (known && known.source === source && known.width === width && known.height === height) return known.saliency;
  let saliency = null;
  try {
    const canvas = image.ownerDocument.createElement("canvas");
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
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
  cache.set(image, { source, width, height, saliency });
  return saliency;
}

/** On load or resize, apply these CSS px width/height and objectPosition to a centered object-fit:cover image. */
export function getFramePhotoLayout(image: HTMLImageElement, viewportWidth: number, viewportHeight: number, fill = false): FramePhotoLayout {
  return calculateFramePhotoLayout(inspectPhoto(image), image.naturalWidth, image.naturalHeight, viewportWidth, viewportHeight, fill);
}

/** Position for the old full-cover behavior; use getFramePhotoLayout for Window Light. */
export function getFrameObjectPosition(image: HTMLImageElement, viewportWidth: number, viewportHeight: number): string {
  return cssPosition(frameCropPosition(inspectPhoto(image), image.naturalWidth, image.naturalHeight, viewportWidth, viewportHeight));
}
