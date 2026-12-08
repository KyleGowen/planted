"use client";

import { ChevronLeft, ChevronRight, Maximize, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { plantImageSrc } from "@/lib/plantMediaUrl";
import { albumPhotos, photoDate, type JournalPhoto } from "./photoDecks";
import styles from "./HistoricalPhotoViewer.module.css";

function PhotoAsset({ src, alt, thumbnail = false }: { src: string; alt: string; thumbnail?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className={styles.unavailable}>{thumbnail ? "Unavailable" : "This photo couldn’t load."}</span>;
  return (
    // Preserve the local original in the viewer; do not require any external optimizer.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} loading={thumbnail ? "lazy" : "eager"} draggable={false} onError={() => setFailed(true)} />
  );
}

/** A view-only photo album, separate from the journal's care records. */
export function HistoricalPhotoViewer({
  children,
  latest,
  photos,
  plantName,
}: {
  children: ReactNode;
  latest?: string | null;
  photos: readonly JournalPhoto[];
  plantName: string;
}) {
  const hero = plantImageSrc(latest);
  const album = albumPhotos(latest, photos);
  const history = album.filter((photo) => photo.src !== hero);
  const [active, setActive] = useState<string | null>(null);
  const selectedIndex = active === null ? -1 : Math.max(0, album.findIndex((photo) => photo.src === active));
  const selected = album[selectedIndex];
  const open = Boolean(selected);
  const titleId = useId();
  const historyId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const gesture = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  function openPhoto(src: string, from: HTMLButtonElement) {
    trigger.current = from;
    setActive(src);
  }

  function move(delta: number) {
    const next = album[selectedIndex + delta];
    if (next) setActive(next.src);
  }

  function endSwipe(event: PointerEvent<HTMLElement>) {
    const started = gesture.current;
    if (!started || started.pointerId !== event.pointerId) return;
    gesture.current = null;
    const x = event.clientX - started.x;
    const y = event.clientY - started.y;
    if (Math.abs(x) >= 44 && Math.abs(x) > Math.abs(y) * 1.4) move(x < 0 ? 1 : -1);
  }

  return (
    <>
      <div className={styles.hero}>
        {children}
        {hero && (
          <button
            className={styles.heroTrigger}
            type="button"
            aria-label={`Open photo viewer for ${plantName}`}
            aria-haspopup="dialog"
            onClick={(event) => openPhoto(hero, event.currentTarget)}
          >
            <span className={styles.expand} title="Open photo viewer">
              <Maximize size={17} aria-hidden="true" />
            </span>
          </button>
        )}
      </div>
      {history.length > 0 && (
        <section className={styles.history} aria-labelledby={historyId}>
          <h2 id={historyId} className={styles.label}>Photo history</h2>
          <ul className={styles.thumbnails}>
            {history.map((photo, i) => (
              <li key={photo.src}>
                <button
                  className={styles.thumbnail}
                  type="button"
                  aria-label={photo.date ? `View photo from ${photoDate(photo.date)}` : `View older photo ${i + 1}`}
                  aria-haspopup="dialog"
                  onClick={(event) => openPhoto(photo.src, event.currentTarget)}
                >
                  <PhotoAsset src={photo.src} alt="" thumbnail />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <dialog
        ref={dialog}
        className={styles.viewer}
        aria-labelledby={titleId}
        onClose={() => {
          setActive(null);
          if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
          trigger.current = null;
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            move(event.key === "ArrowRight" ? 1 : -1);
          }
        }}
      >
        {selected && (
          <div className={styles.layout}>
            <header className={styles.header}>
              <h2 id={titleId}>{plantName}</h2>
              <button type="button" className={styles.control} aria-label="Close photo viewer" onClick={() => dialog.current?.close()}>
                <X size={23} strokeWidth={1.7} aria-hidden="true" />
              </button>
            </header>
            <div
              className={styles.stage}
              onPointerDown={(event) => {
                if (event.pointerType !== "touch" || !event.isPrimary) return;
                gesture.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerUp={endSwipe}
              onPointerCancel={() => { gesture.current = null; }}
            >
              <PhotoAsset key={selected.src} src={selected.src} alt={`Photo of ${plantName}`} />
            </div>
            <footer className={styles.footer}>
              {album.length > 1 && (
                <button type="button" className={styles.control} aria-disabled={selectedIndex <= 0} aria-label="Newer photo" onClick={() => move(-1)}>
                  <ChevronLeft size={23} strokeWidth={1.7} aria-hidden="true" />
                </button>
              )}
              <p className={styles.counter} aria-live="polite">
                <span>{hero === selected.src ? "Latest photo" : selected.date ? <time dateTime={selected.date}>{photoDate(selected.date)}</time> : "Photo history"}</span>
                {album.length > 1 && <small>{selectedIndex + 1} of {album.length}</small>}
              </p>
              {album.length > 1 && (
                <button type="button" className={styles.control} aria-disabled={selectedIndex >= album.length - 1} aria-label="Older photo" onClick={() => move(1)}>
                  <ChevronRight size={23} strokeWidth={1.7} aria-hidden="true" />
                </button>
              )}
            </footer>
          </div>
        )}
      </dialog>
    </>
  );
}
