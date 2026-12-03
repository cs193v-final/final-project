// Full-size originals, downloaded only when they're needed (#327): when a
// reviewer opens a photo at full size, approves it, or exports it, and through
// `npm run images:fetch-approved`. `images:find` saves only previews. Scripts
// only.
//
// An original is downloaded once: if it's already in the theme's folder it's
// used as it is, and if another theme saved the same photo it's copied from
// there. A download is checked before it's kept: a real image, at least
// `minWidth` wide, and for Commons photos the SHA-1 Commons gave.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import sharp from "sharp";

import type { Http } from "./http.ts";
import { DEFAULT_MIN_WIDTH, indexCandidates, MAX_DOWNLOAD_BYTES, sourceKey, type Candidate } from "./openverse.ts";
import { reviewedCandidates } from "./review.ts";

/** "here": already downloaded; "copied": from another theme's folder; "downloaded": just now. */
export type OriginalResult = "here" | "copied" | "downloaded";

/** Makes sure `candidate`'s original is in `themeDir`. Throws a message a person can act on. */
export async function ensureOriginal(themeDir: string, candidate: Candidate, http: Http, { minWidth = DEFAULT_MIN_WIDTH } = {}): Promise<OriginalResult> {
  const target = join(themeDir, candidate.file);
  if (existsSync(target)) return "here";

  const keys = [sourceKey(candidate), candidate.sha1 === undefined ? null : `sha1:${candidate.sha1}`].flatMap((k) => (k === null ? [] : [k]));
  const index = indexCandidates(dirname(themeDir));
  for (const { dir, candidate: other } of keys.flatMap((k) => index.get(k) ?? [])) {
    const file = join(dir, other.file);
    if (dir !== themeDir && existsSync(file)) {
      copyFileSync(file, target);
      return "copied";
    }
  }

  if (candidate.originalUrl === undefined) throw new Error(`${candidate.id}: no full-size photo to download`);
  const result = await http.request(candidate.originalUrl, { maxBytes: MAX_DOWNLOAD_BYTES });
  if (!result.ok) {
    const why = result.gaveUp === "too-large" ? "it's over 60 MB" : result.status === 0 ? "no answer" : `HTTP ${result.status}`;
    throw new Error(`${candidate.id}: couldn't download the full-size photo (${why}); try again later`);
  }
  const bytes = result.body;
  if (candidate.sha1 !== undefined && createHash("sha1").update(bytes).digest("hex") !== candidate.sha1) {
    throw new Error(`${candidate.id}: the full-size photo didn't match Commons' checksum; try again later`);
  }
  let width: number;
  try {
    const meta = await sharp(bytes).metadata();
    if (meta.width === undefined || meta.height === undefined || !["jpeg", "png", "webp"].includes(meta.format ?? "")) throw new Error();
    // EXIF orientation 5–8 swaps width and height when shown.
    width = (meta.orientation ?? 1) >= 5 ? meta.height : meta.width;
  } catch {
    throw new Error(`${candidate.id}: the full-size download isn't a photo`);
  }
  if (width < minWidth) throw new Error(`${candidate.id}: the full-size photo is really ${width} px wide, under ${minWidth}`);
  try {
    writeFileSync(target, bytes, { flag: "wx" }); // "wx": never overwrite a file
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return "here"; // fetched meanwhile
    throw error;
  }
  return "downloaded";
}

export type Originals = { ensure(themeDir: string, candidate: Candidate): Promise<OriginalResult> };

/** `ensureOriginal` that never downloads the same photo twice at once (approve, then export straight away). */
export function createOriginals(http: Http, options: { minWidth?: number } = {}): Originals {
  const inFlight = new Map<string, Promise<OriginalResult>>();
  return {
    ensure(themeDir, candidate) {
      const key = join(themeDir, candidate.file);
      const running = inFlight.get(key);
      if (running !== undefined) return running;
      const promise = ensureOriginal(themeDir, candidate, http, options).finally(() => inFlight.delete(key));
      inFlight.set(key, promise);
      return promise;
    },
  };
}

export type FetchSummary = { downloaded: number; copied: number; here: number; failed: { id: string; error: string }[] };

/** Downloads the originals of a theme's approved photos (`npm run images:fetch-approved`). */
export async function fetchApprovedOriginals(themeDir: string, originals: Originals, log: (line: string) => void = () => {}): Promise<FetchSummary> {
  const summary: FetchSummary = { downloaded: 0, copied: 0, here: 0, failed: [] };
  const approved = reviewedCandidates(themeDir).filter((c) => c.review.status === "approved");
  await Promise.all(
    approved.map(async (c) => {
      try {
        const result = await originals.ensure(themeDir, c);
        summary[result]++;
        if (result !== "here") log(`${c.id}: ${result}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        summary.failed.push({ id: c.id, error: message });
        log(message);
      }
    }),
  );
  return summary;
}
