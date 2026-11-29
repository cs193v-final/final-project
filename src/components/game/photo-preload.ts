import { useEffect, useRef, useState } from "react";

// Loading the round's photo before its clock starts (#279). The server sends
// the photo's URL from the ready screen on; the ready screen loads and decodes
// it here without showing it, and Start round waits for it. So the download
// never comes out of the player's time, and the first frame of the effect can
// be drawn as soon as the clock runs (the AI solver also times from an
// already-decoded photo, #257).

/** Photos kept decoded: the current round's, with room for the one before and after. */
const MAX_KEPT = 3;

const photos = new Map<string, Promise<HTMLImageElement>>();

/**
 * Loads and decodes the photo at `src`, once: later calls for the same URL
 * share the same decoded image (the effect canvas draws from it). Rejects if
 * it doesn't load; a failed photo isn't kept, so the next call tries again.
 */
export function preloadPhoto(src: string): Promise<HTMLImageElement> {
  const kept = photos.get(src);
  if (kept !== undefined) {
    // The most recently used goes last, so the oldest is dropped first.
    photos.delete(src);
    photos.set(src, kept);
    return kept;
  }
  const image = new Image();
  image.decoding = "async";
  image.src = src;
  const loading = Promise.resolve()
    .then(() => image.decode())
    .catch((error: unknown) => {
      // Some browsers reject decode() for a photo that did load (a very large
      // one, or one decoded on demand). It's still drawable.
      if (image.complete && image.naturalWidth > 0) return;
      throw error;
    })
    .then(() => image);
  photos.set(src, loading);
  loading.catch(() => {
    if (photos.get(src) === loading) photos.delete(src);
  });
  while (photos.size > MAX_KEPT) photos.delete(photos.keys().next().value!);
  return loading;
}

/** Forgets every kept photo. For tests, which fake a different photo under the same URL. */
export function forgetPreloadedPhotos(): void {
  photos.clear();
}

/** Until this long, a photo that's still loading isn't mentioned: most decode sooner, and a flash of "Loading" every round is noise. */
export const PHOTO_QUIET_MS = 400;

/** After this long still loading, Start round lets the player start anyway (#279's cap). */
export const PHOTO_SLOW_MS = 10_000;

/**
 * Where the round's photo is, on the ready screen:
 * - `waiting`: just asked for. Nothing is said yet.
 * - `loading`: still loading after `PHOTO_QUIET_MS`, and the screen says so.
 * - `slow`: still loading after `PHOTO_SLOW_MS`. The round may start anyway,
 *   and the player is told the clock will run while it loads, so a bad
 *   connection never leaves them stuck.
 * - `ready`: decoded, so the effect can draw its first frame at once.
 * - `failed`: it didn't load. Try again loads it again.
 * Until it's `ready` (or `slow`), pressing Start round waits for it
 * (`useStartAfterPhoto`).
 */
export type PhotoStatus = "waiting" | "loading" | "slow" | "ready" | "failed";

/** Whether the round may start now for this photo status (null: no photo to wait for). */
export function canStart(status: PhotoStatus | null): boolean {
  return status === null || status === "ready" || status === "slow";
}

/**
 * What the ready screen says about the photo, or "" when there's nothing to
 * say. `queued`: Start round was pressed and the round is waiting for it.
 */
export function photoStatusText(status: PhotoStatus | null, queued = false): string {
  if (queued && (status === "waiting" || status === "loading")) return "Loading the photo… The round starts as soon as it's in.";
  switch (status) {
    case "loading":
      return "Loading the photo…";
    case "slow":
      return "The photo is still loading. You can start anyway, but the clock runs while it loads.";
    case "failed":
      return "The photo didn't load. Check your connection and try again.";
    default:
      return "";
  }
}

/**
 * Loads `src` on the ready screen (#279) and says how it's going. Null when
 * there's no photo to wait for (`src` missing). `retry` loads a failed photo
 * again.
 */
export function usePhotoPreload(src: string | null | undefined): { status: PhotoStatus | null; key: string; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const key = `${attempt}:${src ?? ""}`;
  const [seen, setSeen] = useState<{ key: string; status: Exclude<PhotoStatus, "waiting"> } | null>(null);

  useEffect(() => {
    if (!src) return;
    let current = true;
    let settled = false;
    const later = (status: "loading" | "slow") => () => {
      if (current && !settled) setSeen({ key, status });
    };
    const quiet = setTimeout(later("loading"), PHOTO_QUIET_MS);
    const slow = setTimeout(later("slow"), PHOTO_SLOW_MS);
    preloadPhoto(src).then(
      () => {
        settled = true;
        if (current) setSeen({ key, status: "ready" });
      },
      () => {
        settled = true;
        if (current) setSeen({ key, status: "failed" });
      },
    );
    return () => {
      current = false;
      clearTimeout(quiet);
      clearTimeout(slow);
    };
  }, [src, key]);

  const retry = () => setAttempt((n) => n + 1);
  if (!src) return { status: null, key, retry };
  return { status: seen?.key === key ? seen.status : "waiting", key, retry };
}

/**
 * Start round on the ready screen (#279). `press` starts the round at once if
 * the photo can be drawn; pressed earlier, the start waits for it (`queued`)
 * and goes out as soon as the photo is in, so an early click or Enter isn't
 * lost and the clock still never runs before the first frame. A waiting start
 * is dropped if the photo fails (Try again, then Start round again) or the
 * round changes.
 */
export function useStartAfterPhoto(
  src: string | null | undefined,
  onStart: () => void,
): { status: PhotoStatus | null; queued: boolean; press: () => void; retry: () => void } {
  const { status, key, retry } = usePhotoPreload(src);
  // The press waiting for the photo, if any. A new object per press, so each starts at most once.
  const [pressed, setPressed] = useState<{ key: string } | null>(null);
  // A new photo (or none, between rounds) forgets a press made for the last one.
  const [pressedSrc, setPressedSrc] = useState(src);
  if (pressedSrc !== src) {
    setPressedSrc(src);
    setPressed(null);
  }
  const waitingPress = pressed !== null && pressed.key === key && status !== "failed" ? pressed : null;
  const ready = canStart(status);

  const started = useRef<object | null>(null);
  useEffect(() => {
    if (waitingPress === null || !ready || started.current === waitingPress) return;
    started.current = waitingPress;
    onStart();
  }, [waitingPress, ready, onStart]);

  const press = () => {
    if (ready) onStart();
    else setPressed({ key });
  };
  return { status, queued: waitingPress !== null && !ready, press, retry };
}
