"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { call, endpoint, type Specimen } from "@/lib/fieldNotes";
import { advanceFrame, frameSlides, FRAME_DURATION_MS, photoDate } from "./photoDecks";
import { getFramePhotoLayout } from "./frameCrop";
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

function FramePhoto({ src, onError }: { src: string; onError: () => void }) {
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
      const result = getFramePhotoLayout(image, width, height);
      setLayout({ ...result, inset: result.width + 1 < width || result.height + 1 < height });
    }
  }, []);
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
      {layout?.inset && (
        // Decorative only, reuses the same already-loaded URL.
        // eslint-disable-next-line @next/next/no-img-element
        <img className={styles.ambient} src={src} alt="" aria-hidden="true" />
      )}
      {/* The journal and original photo are not changed. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={photo} className={styles.image}
        style={layout ? { width: layout.width, height: layout.height, objectPosition: layout.objectPosition, objectFit: "cover" } : undefined}
        src={src} alt="" fetchPriority="high" onLoad={recrop} onError={onError} />
    </div>
  );
}

export function WindowLight() {
  const router = useRouter();
  const [index, setIndex] = useState(0);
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
  const current = count ? slides[index % count] : undefined;
  const next = useCallback(() => {
    if (count > 1) setIndex((before) => advanceFrame(before, count));
  }, [count]);
  const previous = useCallback(() => {
    if (count > 1) setIndex((before) => (before + count - 1) % count);
  }, [count]);
  useScreenWakeLock(Boolean(current));

  useEffect(() => {
    if (count <= 1) return;
    const timer = window.setTimeout(next, FRAME_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [count, current?.id, current?.src, next]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key === "ArrowRight" && count > 1) {
        event.preventDefault();
        next();
      } else if (event.key === "ArrowLeft" && count > 1) {
        event.preventDefault();
        previous();
      } else if (event.key === "Escape") {
        router.replace("/field-notes");
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [count, next, previous, router]);

  const message = catalog.isPending
    ? "Opening frame mode…"
    : catalog.isError
      ? "Could not load your plant photos."
      : candidates.length ? "These photos didn’t load." : "Add a plant photo to start frame mode.";

  return (
    <main id="journal-content" className={styles.frame} aria-label="Window Light frame mode">
      {current ? (
        <figure className={styles.slide} key={current.id + ":" + current.src}>
          <FramePhoto src={current.src} onError={() => setUnavailable((before) => new Set([...before, current.src]))} />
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
      ) : (
        <div className={styles.message}>
          <p role="status">{message}</p>
          {(catalog.isError || candidates.length > 0) && (
            <button className={styles.retry} type="button" onClick={() => {
              setIndex(0);
              setUnavailable(new Set());
              void catalog.refetch();
            }}>Try again</button>
          )}
        </div>
      )}
      <Link href="/field-notes" replace className={`${styles.control} ${styles.exit}`}
        aria-label="Exit Frame Mode" title="Exit Frame Mode (Esc)">
        <X size={19} strokeWidth={1.7} aria-hidden="true" />
      </Link>
      {count > 1 && (
        <>
          <button className={`${styles.control} ${styles.previous}`} type="button" aria-label="Previous photo" title="Previous photo" onClick={previous}>
            <ArrowLeft size={24} strokeWidth={1.7} aria-hidden="true" />
          </button>
          <button className={`${styles.control} ${styles.next}`} type="button" aria-label="Next plant" title="Next plant" onClick={next}>
            <ArrowRight size={24} strokeWidth={1.7} aria-hidden="true" />
          </button>
        </>
      )}
    </main>
  );
}
