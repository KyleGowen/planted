"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Maximize, Minimize, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { call, endpoint, type Specimen } from "@/lib/fieldNotes";
import { advanceFrame, frameSlides, FRAME_DURATION_MS, photoDate } from "./photoDecks";
import { getFramePhotoLayout, pairedColumnShare } from "./frameCrop";
import styles from "./WindowLight.module.css";

function useScreenWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let sentinel: WakeLockSentinel | null = null;
    let pending = false;
    let cancelled = false;
    async function request() {
      if (pending || sentinel || document.visibilityState !== "visible") return;
      pending = true;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (cancelled || document.visibilityState !== "visible") {
          await lock.release();
          return;
        }
        sentinel = lock;
        lock.addEventListener("release", () => { if (sentinel === lock) sentinel = null; }, { once: true });
      } catch {
        // Not all phones allow wake lock over an ordinary LAN HTTP connection.
      } finally {
        pending = false;
      }
    }
    void request();
    document.addEventListener("visibilitychange", request);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", request);
      void sentinel?.release().catch(() => {});
    };
  }, [active]);
}

const pairedViewport = "(min-width: 700px) and (min-aspect-ratio: 5/4)";
const wideSnapshot = () => window.matchMedia(pairedViewport).matches;
const serverWideSnapshot = () => false;
function subscribeToWide(callback: () => void) {
  const media = window.matchMedia(pairedViewport);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function FramePhoto({ src, onError, onDimensions, paired }: {
  src: string;
  onError: () => void;
  onDimensions: (src: string, ratio: number) => void;
  paired: boolean;
}) {
  const photo = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<(ReturnType<typeof getFramePhotoLayout> & { inset: boolean })>();
  const recrop = useCallback(() => {
    const image = photo.current;
    if (!image || !image.naturalWidth || !image.naturalHeight) return;
    const viewport = stage.current;
    if (!viewport) return;
    const { width, height } = viewport.getBoundingClientRect();
    if (width > 0 && height > 0) {
      const result = getFramePhotoLayout(image, width, height, paired);
      setLayout({ ...result, inset: result.width + 1 < width || result.height + 1 < height });
    }
  }, [paired]);
  useEffect(() => {
    const viewport = stage.current;
    if (!viewport) return;
    recrop();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", recrop);
      return () => window.removeEventListener("resize", recrop);
    }
    const observer = new ResizeObserver(recrop);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [recrop]);

  return (
    <div ref={stage} className={styles.photoStage}>
      {layout?.inset && !paired && (
        // Decorative only, reuses the same already-loaded URL.
        // eslint-disable-next-line @next/next/no-img-element
        <img className={styles.ambient} src={src} alt="" aria-hidden="true" />
      )}
      {/* The journal and original photo are not changed. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={photo} className={styles.image}
        style={paired
          ? { objectFit: "cover", objectPosition: layout?.objectPosition }
          : layout ? { width: layout.width, height: layout.height, objectPosition: layout.objectPosition, objectFit: "cover" } : undefined}
        src={src} alt="" fetchPriority="high" onLoad={event => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          onDimensions(src, naturalWidth / naturalHeight);
          recrop();
        }} onError={onError} />
    </div>
  );
}

export function WindowLight() {
  const router = useRouter();
  const frame = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [index, setIndex] = useState(0);
  const wide = useSyncExternalStore(subscribeToWide, wideSnapshot, serverWideSnapshot);
  const [ratios, setRatios] = useState<ReadonlyMap<string, number>>(new Map());
  const setRatio = useCallback((src: string, ratio: number) => {
    setRatios(before => before.get(src) === ratio ? before : new Map(before).set(src, ratio));
  }, []);
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(new Set());
  const catalog = useQuery({
    queryKey: ["field-notes", "plants"],
    queryFn: () => call<Specimen[]>(endpoint()),
    staleTime: 60_000,
    refetchOnMount: "always",
    refetchInterval: FRAME_DURATION_MS,
  });
  const candidates = frameSlides(catalog.data ?? []);
  const slides = candidates.filter((slide) => !unavailable.has(slide.src));
  const count = slides.length;
  const slot = count ? index % count : 0;
  const single = slides[slot];
  const pairStart = slot - slot % 2;
  const first = slides[pairStart], second = slides[pairStart + 1];
  const partner = slot === pairStart ? second : first;
  const currentRatio = single ? ratios.get(single.src) : undefined;
  const partnerSrc = wide && currentRatio !== undefined && currentRatio > 0 && currentRatio < 1 &&
    partner?.src !== single?.src && partner && !ratios.has(partner.src) ? partner.src : undefined;
  // Read just the neighboring photo's natural size, not the whole collection.
  useEffect(() => {
    if (!partnerSrc) return;
    const probe = new Image();
    probe.onload = () => setRatio(partnerSrc, probe.naturalWidth / probe.naturalHeight);
    probe.onerror = () => setRatio(partnerSrc, 0);
    probe.src = partnerSrc;
    return () => { probe.onload = null; probe.onerror = null; };
  }, [partnerSrc, setRatio]);
  const portrait = (src: string) => (ratios.get(src) ?? 0) > 0 && (ratios.get(src) ?? 0) < 1;
  const paired = wide && !!first && !!second && first.src !== second.src && portrait(first.src) && portrait(second.src);
  const visible = paired ? [first, second] : single ? [single] : [];
  const moveable = count > (paired ? 2 : 1);
  const nextSlot = advanceFrame(paired ? pairStart + 1 : slot, count);
  const previousSlot = count ? ((paired ? pairStart : slot) + count - 1) % count : 0;
  useScreenWakeLock(Boolean(single));

  useEffect(() => {
    if (!moveable) return;
    const timer = window.setTimeout(() => setIndex(nextSlot), FRAME_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [moveable, single?.id, single?.src, nextSlot]);

  useEffect(() => {
    function handleFullscreenChange() {
      setFullscreen(document.fullscreenElement === frame.current);
    }
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  async function enterFullscreen() {
    const element = frame.current;
    if (!element) return;
    setFullscreenError(false);
    try {
      await element.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }

  const exitFullscreen = useCallback(() => {
    if (document.fullscreenElement === frame.current) {
      void document.exitFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key === "ArrowRight" && moveable) {
        event.preventDefault();
        setIndex(nextSlot);
      } else if (event.key === "ArrowLeft" && moveable) {
        event.preventDefault();
        setIndex(previousSlot);
      } else if (event.key === "Escape" && !event.repeat) {
        if (fullscreen || document.fullscreenElement === frame.current) {
          event.preventDefault();
          exitFullscreen();
        } else {
          router.replace("/field-notes");
        }
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [exitFullscreen, fullscreen, moveable, nextSlot, previousSlot, router]);

  const message = catalog.isPending
    ? "Opening frame mode…"
    : catalog.isError
      ? "Could not load your plant photos."
      : candidates.length ? "These photos didn’t load." : "Add a plant photo to start frame mode.";

  return (
    <main ref={frame} id="journal-content" className={styles.frame} aria-label="Window Light frame mode"
      onClickCapture={event => {
        if (document.fullscreenElement !== frame.current) return;
        event.preventDefault();
        event.stopPropagation();
        exitFullscreen();
      }}>
      {visible.length ? (
        <div className={paired ? styles.photoPair : styles.singlePhoto}
          style={paired ? { "--first-column": `${100 * pairedColumnShare(ratios.get(first.src) ?? 0, ratios.get(second.src) ?? 0)}%` } as CSSProperties : undefined}>
          {visible.map(current => (
            <figure className={styles.slide} key={current.id + ":" + current.src}>
              <FramePhoto src={current.src} paired={paired} onDimensions={setRatio}
                onError={() => setUnavailable((before) => new Set([...before, current.src]))} />
              <figcaption className={styles.caption}>
                <span className={styles.plant}>{current.name}</span>
                {(current.room || current.date) && (
                  <span className={styles.room}>
                    {current.room}
                    {current.room && current.date && " · "}
                    {current.date && <time dateTime={current.date}>{photoDate(current.date)}</time>}
                  </span>
                )}
              </figcaption>
            </figure>
          ))}
        </div>
      ) : (
        <div className={styles.message}>
          <p role="status">{message}</p>
          {!fullscreen && (catalog.isError || candidates.length > 0) && (
            <button className={styles.retry} type="button" onClick={() => {
              setIndex(0);
              setUnavailable(new Set());
              setRatios(new Map());
              void catalog.refetch();
            }}>Try again</button>
          )}
        </div>
      )}
      <div className={styles.toolbar}>
        <button className={styles.control} type="button"
          aria-label={fullscreen ? "Exit full screen" : "Enter full screen"}
          title={fullscreen ? "Exit full screen (Esc or click anywhere)" : "Enter full screen"}
          onClick={fullscreen ? exitFullscreen : enterFullscreen}>
          {fullscreen ? <Minimize size={19} strokeWidth={1.7} aria-hidden="true" /> : <Maximize size={19} strokeWidth={1.7} aria-hidden="true" />}
        </button>
        {!fullscreen && (
          <Link href="/field-notes" replace className={styles.control}
            aria-label="Exit Frame Mode" title="Exit Frame Mode (Esc)">
            <X size={19} strokeWidth={1.7} aria-hidden="true" />
          </Link>
        )}
        {fullscreenError && <p className={styles.fullscreenStatus} role="status">Full screen is unavailable.</p>}
      </div>
      {!fullscreen && moveable && (
        <>
          <button className={`${styles.control} ${styles.previous}`} type="button" aria-label="Previous photo" title="Previous photo" onClick={() => setIndex(previousSlot)}>
            <ArrowLeft size={24} strokeWidth={1.7} aria-hidden="true" />
          </button>
          <button className={`${styles.control} ${styles.next}`} type="button" aria-label="Next plant" title="Next plant" onClick={() => setIndex(nextSlot)}>
            <ArrowRight size={24} strokeWidth={1.7} aria-hidden="true" />
          </button>
        </>
      )}
    </main>
  );
}
