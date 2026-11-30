// Image picker, step 1 (#179): find openly licensed photo candidates for a
// person to review (#180). Scripts only: app code never imports this. Run
// through `npm run images:find` (scripts/find-images.ts), which explains the
// options.
//
// Two sources: Openverse (Wikimedia Commons photos, the default) and NASA's
// image library (`src/images/nasa.ts`, #327).
//
// Openverse filters, in order:
// - license: only CC0, the Public Domain Mark, CC BY and CC BY-SA. No NC or
//   ND: cropping a photo counts as changing it.
// - from Wikimedia Commons (the only source with full-size originals), JPEG
//   files only (drawings and diagrams are mostly PNG or SVG), not marked
//   mature or sensitive;
// - at least `minWidth` pixels wide (about 3,000): on Openverse's numbers
//   first, then on the original's real size from Commons (`commons.ts`);
// - CC BY and BY-SA need a named creator to credit.
//
// Credits mark BY and BY-SA photos as cropped, since the game shows crops and
// those licenses require saying a photo was changed.
//
// Two-stage downloads (#327): finding saves only each candidate's details and
// a ~1,280 px preview (`pz-….preview.jpg`), which is all the review page
// needs. The full-size original (`pz-….jpg`, 3–8 MB) is downloaded later, only
// for photos a person opens at full size, approves or exports
// (`originals.ts`). A photo already saved for another theme is copied, never
// downloaded again.
//
// Files are named with random `pz-` ids, never the photo's title or the
// answer (titles often name the subject). Requests go through `http.ts`: the
// project's User-Agent, one API request at a time with a pause, at most two
// image downloads at once, and a polite back-off on HTTP 429/503.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import sharp from "sharp";

import { commonsFiles, pageIdOf, PREVIEW_WIDTH } from "./commons.ts";
import type { Http, HttpResult, StoppedLane } from "./http.ts";
import { copyrightProblem, nasaSearchUrl, parseNasaItem, type NasaItem } from "./nasa.ts";

// Moved to http.ts (#327); still exported here for older callers (#325).
export { fetchWithBackoff, realSleep, USER_AGENT, type Fetch, type Sleep } from "./http.ts";

export const OPENVERSE_API = "https://api.openverse.org/v1/images/";

/** Openverse's names for the licenses that let us crop and show a photo with credit. */
export const ALLOWED_LICENSES = ["cc0", "pdm", "by", "by-sa"] as const;
export type AllowedLicense = (typeof ALLOWED_LICENSES)[number];

/** The 1,920 px practice photos already look soft at 14× zoom. */
export const DEFAULT_MIN_WIDTH = 3000;

/** A downloaded original bigger than this is refused (and not saved). */
export const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;

/** A preview is about 1,280 px wide; anything this big isn't one. */
export const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;

export type PhotoSource = "openverse" | "nasa";
export const PHOTO_SOURCES: readonly PhotoSource[] = ["openverse", "nasa"];

/** The fields we read from an Openverse image result. Anything may be missing. */
export type OpenverseImage = {
  id?: unknown;
  title?: unknown;
  url?: unknown;
  foreign_landing_url?: unknown;
  creator?: unknown;
  license?: unknown;
  license_version?: unknown;
  provider?: unknown;
  source?: unknown;
  width?: unknown;
  height?: unknown;
  filetype?: unknown;
  mature?: unknown;
  unstable__sensitivity?: unknown;
};

export type Credit = { source: string; license: string; url?: string };

/**
 * One saved candidate, as listed in the folder's `candidates.json`. Lists
 * written before two-stage downloads (#327) have no `source`, `preview` or
 * `originalUrl`: their `file` was downloaded straight away.
 */
export type Candidate = {
  id: string; // random "pz-…" id, also the file name
  file: string; // the full-size original, e.g. "pz-1a2b3c4d.jpg", next to candidates.json; may not be downloaded yet
  answer: string;
  width: number; // the original's
  height: number;
  credit: Credit;
  title: string; // for the reviewer only; never used in a file name or shown to players
  fingerprint?: string; // what the photo looks like (see `fingerprint`), to skip copies; older lists may lack it
  openverseId?: string; // Openverse photos
  source?: PhotoSource;
  sourceId?: string; // the photo's id at its source (Openverse id, NASA id)
  originalUrl?: string; // where `file` is downloaded from, when it's needed
  preview?: string; // e.g. "pz-1a2b3c4d.preview.jpg", about 1,280 px wide: what the review page shows
  sha1?: string; // Commons' SHA-1 of the original, checked when it's downloaded
};

/** Identifies a photo across themes and runs: its source and its id there. */
export function sourceKey(c: Pick<Candidate, "source" | "sourceId" | "openverseId">): string | null {
  if (c.source !== undefined && c.sourceId !== undefined) return `${c.source}:${c.sourceId}`;
  return c.openverseId === undefined ? null : `openverse:${c.openverseId}`;
}

/**
 * Commons often has the same photo several times (re-uploads, other sizes, a
 * lightly edited copy), under different files. Two photos whose fingerprints
 * differ in at most this many of 64 bits count as the same photo. Measured on
 * real candidates (Nov 26): an exact copy is 0, a different shot of the same
 * subject by the same photographer, cropped and zoomed, is 26.
 */
export const DUPLICATE_DISTANCE = 8;

/**
 * A 64-bit "difference hash" of the photo as 16 hex digits: shrink it to 9×8
 * grey pixels and record, for each row, whether each pixel is brighter than
 * the next. Resizing, recompression and small colour edits barely change it;
 * a different crop or shot changes it a lot.
 */
export async function fingerprint(input: Buffer | string): Promise<string> {
  const px = await sharp(input).rotate().greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits = (bits << 1n) | (px[y * 9 + x]! > px[y * 9 + x + 1]! ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, "0");
}

/** How many of the 64 bits differ between two fingerprints. */
export function fingerprintDistance(a: string, b: string): number {
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (diff > 0n) {
    count += Number(diff & 1n);
    diff >>= 1n;
  }
  return count;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

export function isAllowedLicense(license: unknown): license is AllowedLicense {
  return (ALLOWED_LICENSES as readonly unknown[]).includes(license);
}

const PROVIDERS: Record<string, string> = {
  wikimedia: "Wikimedia Commons",
  flickr: "Flickr",
  nappy: "nappy",
  rawpixel: "rawpixel",
  stocksnap: "StockSnap",
};

function providerName(image: OpenverseImage): string {
  const key = isText(image.source) ? image.source : isText(image.provider) ? image.provider : "Openverse";
  return PROVIDERS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

/** "CC BY-SA 4.0, cropped", "CC0 1.0", "Public Domain Mark 1.0". `null` for a license we don't allow. */
export function licenseLabel(license: unknown, version: unknown): string | null {
  if (!isAllowedLicense(license)) return null;
  const v = isText(version) ? ` ${version.trim()}` : "";
  switch (license) {
    case "cc0":
      return `CC0${v}`;
    case "pdm":
      return `Public Domain Mark${v}`;
    case "by":
      return `CC BY${v}, cropped`;
    case "by-sa":
      return `CC BY-SA${v}, cropped`;
  }
}

/**
 * The credit players see after the round: creator and site, the license
 * (marked cropped where the license requires it) and the photo's page.
 * `null` when the photo can't be credited properly (a BY or BY-SA photo with
 * no creator, or no page to link to).
 */
export function creditFor(image: OpenverseImage): Credit | null {
  const license = licenseLabel(image.license, image.license_version);
  if (license === null || !isText(image.foreign_landing_url)) return null;
  const needsCreator = image.license === "by" || image.license === "by-sa";
  if (needsCreator && !isText(image.creator)) return null;
  const who = isText(image.creator) ? `${image.creator.trim()}, via ` : "";
  return { source: `${who}${providerName(image)}`, license, url: image.foreign_landing_url };
}

/** Why a search result is skipped, or `null` to download it. */
export function skipReason(image: OpenverseImage, minWidth: number): string | null {
  if (!isText(image.id) || !isText(image.url)) return "no id or image URL";
  if (!isAllowedLicense(image.license)) return `license "${String(image.license)}" isn't allowed`;
  if (image.mature === true) return "marked mature";
  if (Array.isArray(image.unstable__sensitivity) && image.unstable__sensitivity.length > 0) return "marked sensitive";
  if (typeof image.width !== "number" || image.width < minWidth) return `under ${minWidth} px wide`;
  if (isText(image.filetype) && !["jpg", "jpeg"].includes(image.filetype.toLowerCase())) return `a .${image.filetype} file, not a photo`;
  if (creditFor(image) === null) return "can't be credited (no creator or page)";
  return null;
}

/** A random opaque id like the content's ("pz-7c1e9a40"); says nothing about the photo. */
export function newPuzzleId(): string {
  return `pz-${randomBytes(4).toString("hex")}`;
}

/** Lowercase letters, digits and hyphens, for the candidates folder name. */
export function themeSlug(theme: string): string {
  const slug = theme.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "");
  if (slug === "") throw new Error("--theme needs at least one letter or digit");
  return slug;
}

/**
 * Wikimedia Commons only: for Flickr, Rawpixel and StockSnap, Openverse's image
 * URL is a ~1,000 px thumbnail (checked Nov 25), so none of them can pass the
 * width filter. Commons URLs are the original files. (Commons results have no
 * Openverse category, so a "photograph" filter would drop them all.)
 */
export const SEARCH_SOURCE = "wikimedia";

export function searchUrl(answer: string, page: number, pageSize = 20): string {
  const params = new URLSearchParams({
    q: answer,
    license: ALLOWED_LICENSES.join(","),
    source: SEARCH_SOURCE,
    mature: "false",
    page: String(page),
    page_size: String(pageSize),
  });
  return `${OPENVERSE_API}?${params}`;
}

export type FindOptions = {
  answers: string[]; // one search per answer, e.g. the five puzzles of a theme
  outDir: string; // already checked not to be committable
  perAnswer: number; // how many photos to keep for each answer
  minWidth: number;
  maxPages: number; // search result pages to look through per answer
  http: Http;
  log: (line: string) => void;
  source?: PhotoSource; // default "openverse"
};

export type FindSummary = {
  saved: Candidate[];
  skipped: number; // ruled out by a filter
  failed: number; // couldn't be fetched (rate limits, network): a rerun tries them again
  stopped: StoppedLane[]; // hosts that asked us to wait longer than we will
};

/** Reads `candidates.json` in `dir`, or an empty list. */
export function readCandidates(dir: string): Candidate[] {
  const file = join(dir, "candidates.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Candidate[]) : [];
}

function writeCandidates(dir: string, list: Candidate[]) {
  const file = join(dir, "candidates.json");
  writeFileSync(`${file}.tmp`, `${JSON.stringify(list, null, 2)}\n`);
  renameSync(`${file}.tmp`, file); // never a half-written list
}

/** A saved candidate with the folder it's in. */
export type Located = { dir: string; candidate: Candidate };

/**
 * Every candidate saved in the theme folders under `candidatesRoot`
 * (content/candidates/), by source key and by SHA-1, so a photo found again
 * for another theme is copied instead of downloaded twice.
 */
export function indexCandidates(candidatesRoot: string): Map<string, Located[]> {
  const index = new Map<string, Located[]>();
  if (!existsSync(candidatesRoot)) return index;
  for (const entry of readdirSync(candidatesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(candidatesRoot, entry.name);
    let list: Candidate[];
    try {
      list = readCandidates(dir);
    } catch {
      continue; // not a candidates folder we can read
    }
    for (const candidate of list) {
      for (const key of [sourceKey(candidate), candidate.sha1 === undefined ? null : `sha1:${candidate.sha1}`]) {
        if (key !== null) index.set(key, [...(index.get(key) ?? []), { dir, candidate }]);
      }
    }
  }
  return index;
}

/** A photo a search found that passed every filter it could check without downloading. */
type Found = {
  source: PhotoSource;
  sourceId: string;
  title: string;
  credit: Credit;
  width: number; // the original's
  height: number;
  originalUrl: string;
  previewUrl: string;
  sha1?: string;
  metadataUrl?: string; // NASA: checked for a copyright holder before the preview is fetched
};

type SearchPage = { found: Found[]; skipped: number; failed: number; last: boolean };

const isRateLimit = (r: HttpResult) => r.status === 429 || r.status === 503 || r.gaveUp !== undefined;

function parseJson(result: HttpResult): unknown {
  try {
    return JSON.parse(result.body.toString("utf8"));
  } catch {
    return null;
  }
}

/** One page of Openverse results, sizes checked on Commons (one request for the whole page). */
async function openversePage(answer: string, page: number, seen: Set<string>, { http, minWidth, log }: FindOptions): Promise<SearchPage> {
  const result = await http.request(searchUrl(answer, page));
  const body = result.ok ? (parseJson(result) as { results?: OpenverseImage[]; page_count?: number } | null) : null;
  if (body === null) {
    log(`"${answer}": search page ${page} failed (${result.status === 0 ? "no answer" : `HTTP ${result.status}`}); moving on`);
    return { found: [], skipped: 0, failed: 0, last: true };
  }
  const results = Array.isArray(body.results) ? body.results : [];
  const last = results.length === 0 || (typeof body.page_count === "number" && page >= body.page_count);
  let skipped = 0;
  const passing: { image: OpenverseImage; pageId: number }[] = [];
  for (const image of results) {
    if (isText(image.id) && seen.has(`openverse:${image.id}`)) continue;
    const pageId = isText(image.foreign_landing_url) ? pageIdOf(image.foreign_landing_url) : null;
    if (skipReason(image, minWidth) !== null || pageId === null) {
      skipped++;
      continue;
    }
    passing.push({ image, pageId });
  }
  if (passing.length === 0) return { found: [], skipped, failed: 0, last };
  const { files, failed } = await commonsFiles(
    passing.map((p) => p.pageId),
    http,
  );
  const found: Found[] = [];
  for (const { image, pageId } of passing) {
    const file = files.get(pageId);
    if (file === undefined) {
      if (failed === 0) skipped++; // not on Commons any more
      continue;
    }
    if (file.mime !== "image/jpeg") {
      skipped++;
      continue;
    }
    if (file.width < minWidth) {
      log(`  skipped a photo: really ${file.width} px wide, under ${minWidth}`);
      skipped++;
      continue;
    }
    found.push({
      source: "openverse",
      sourceId: image.id as string,
      title: isText(image.title) ? image.title : "",
      credit: creditFor(image)!,
      width: file.width,
      height: file.height,
      originalUrl: file.url,
      previewUrl: file.thumbUrl,
      sha1: file.sha1,
    });
  }
  return { found, skipped, failed: failed > 0 ? passing.length - found.length : 0, last };
}

/** One page of NASA results. Sizes and the preview come with the results. */
async function nasaPage(answer: string, page: number, seen: Set<string>, { http, minWidth, log }: FindOptions): Promise<SearchPage> {
  const result = await http.request(nasaSearchUrl(answer, page));
  const collection = result.ok ? (parseJson(result) as { collection?: { items?: NasaItem[]; links?: { rel?: unknown }[] } } | null)?.collection : undefined;
  if (collection === undefined) {
    log(`"${answer}": NASA search page ${page} failed (${result.status === 0 ? "no answer" : `HTTP ${result.status}`}); moving on`);
    return { found: [], skipped: 0, failed: 0, last: true };
  }
  const items = Array.isArray(collection.items) ? collection.items : [];
  const last = items.length === 0 || !(collection.links ?? []).some((l) => l.rel === "next");
  let skipped = 0;
  const found: Found[] = [];
  for (const item of items) {
    const parsed = parseNasaItem(item, minWidth);
    if ("skip" in parsed) {
      skipped++;
      continue;
    }
    const p = parsed.photo;
    if (seen.has(`nasa:${p.nasaId}`)) continue;
    found.push({ source: "nasa", sourceId: p.nasaId, title: p.title, credit: p.credit, width: p.width, height: p.height, originalUrl: p.originalUrl, previewUrl: p.previewUrl, metadataUrl: p.metadataUrl });
  }
  return { found, skipped, failed: 0, last };
}

type Fetched = { kind: "ok"; bytes: Buffer; print: string } | { kind: "skip"; reason: string } | { kind: "failed"; reason: string };

/** A preview as small as the one we'd download, made from a photo already saved for another theme. */
async function cachedPreview(found: Found, index: Map<string, Located[]>): Promise<Buffer | null> {
  const keys = [`${found.source}:${found.sourceId}`, ...(found.sha1 === undefined ? [] : [`sha1:${found.sha1}`])];
  for (const { dir, candidate } of keys.flatMap((k) => index.get(k) ?? [])) {
    if (candidate.preview !== undefined && existsSync(join(dir, candidate.preview))) return readFileSync(join(dir, candidate.preview));
    if (existsSync(join(dir, candidate.file))) {
      return sharp(join(dir, candidate.file)).rotate().resize({ width: PREVIEW_WIDTH, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    }
  }
  return null;
}

/** NASA's copyright check (when needed), then the preview: reused if we have it, else downloaded. */
async function fetchPreview(found: Found, http: Http, index: Map<string, Located[]>): Promise<Fetched> {
  if (found.metadataUrl !== undefined) {
    const meta = await http.request(found.metadataUrl, { maxBytes: 2 * 1024 * 1024 });
    if (!meta.ok) return isRateLimit(meta) ? { kind: "failed", reason: `metadata: HTTP ${meta.status}` } : { kind: "skip", reason: `no metadata (HTTP ${meta.status})` };
    const parsed = parseJson(meta);
    if (parsed === null || typeof parsed !== "object") return { kind: "skip", reason: "unreadable metadata" };
    const problem = copyrightProblem(parsed as Record<string, unknown>);
    if (problem !== null) return { kind: "skip", reason: problem };
  }
  let bytes = await cachedPreview(found, index);
  if (bytes === null) {
    const result = await http.request(found.previewUrl, { maxBytes: MAX_PREVIEW_BYTES });
    if (!result.ok) {
      const why = result.gaveUp === "too-large" ? "too large" : result.status === 0 ? "no answer" : `HTTP ${result.status}`;
      return isRateLimit(result) && result.gaveUp !== "too-large" ? { kind: "failed", reason: `preview: ${why}` } : { kind: "skip", reason: `preview: ${why}` };
    }
    bytes = result.body;
  }
  try {
    const meta = await sharp(bytes).metadata();
    if (meta.width === undefined || !["jpeg", "png", "webp"].includes(meta.format ?? "")) return { kind: "skip", reason: "the preview isn't a photo" };
  } catch {
    return { kind: "skip", reason: "the preview isn't an image sharp can read" };
  }
  return { kind: "ok", bytes, print: await fingerprint(bytes) };
}

function newCandidateId(dir: string, list: readonly Candidate[]): string {
  for (;;) {
    const id = newPuzzleId();
    if (!list.some((c) => c.id === id) && !existsSync(join(dir, `${id}.jpg`)) && !existsSync(join(dir, `${id}.preview.jpg`))) return id;
  }
}

/**
 * Searches each answer and saves up to `perAnswer` new photos per answer into
 * `outDir`: a preview each, and their details in `candidates.json` (added to
 * what's already there). Never downloads an original. A photo saved before is
 * skipped, and so is a copy of one under another file (`DUPLICATE_DISTANCE`).
 */
export async function findCandidates(options: FindOptions): Promise<FindSummary> {
  const { outDir, perAnswer, maxPages, http, log } = options;
  const source = options.source ?? "openverse";
  mkdirSync(outDir, { recursive: true });
  const list = readCandidates(outDir);
  const seen = new Set(list.flatMap((c) => sourceKey(c) ?? []));
  const index = indexCandidates(dirname(outDir));
  // Fingerprint photos saved by an older version of this script, once.
  let added = false;
  for (const c of list) {
    const file = [c.file, c.preview].find((f) => f !== undefined && existsSync(join(outDir, f)));
    if (c.fingerprint === undefined && file !== undefined) {
      c.fingerprint = await fingerprint(join(outDir, file));
      added = true;
    }
  }
  if (added) writeCandidates(outDir, list);
  const saved: Candidate[] = [];
  let skipped = 0;
  let failed = 0;

  for (const answer of options.answers) {
    let kept = 0;
    for (let page = 1; page <= maxPages && kept < perAnswer; page++) {
      const result = await (source === "nasa" ? nasaPage : openversePage)(answer, page, seen, options);
      skipped += result.skipped;
      failed += result.failed;
      const queue = [...result.found];
      while (queue.length > 0 && kept < perAnswer) {
        // Fetch only as many as we still need, two at a time (http.ts), then judge them in order.
        const batch = queue.splice(0, perAnswer - kept);
        const fetched = await Promise.all(batch.map((f) => fetchPreview(f, http, index)));
        for (const [i, found] of batch.entries()) {
          const got = fetched[i]!;
          if (got.kind !== "ok") {
            log(`  ${got.kind === "failed" ? "couldn't fetch" : "skipped"} a photo: ${got.reason}`);
            if (got.kind === "failed") failed++;
            else skipped++;
            continue;
          }
          const copyOf = list.find((c) => c.fingerprint !== undefined && fingerprintDistance(c.fingerprint, got.print) <= DUPLICATE_DISTANCE);
          if (copyOf !== undefined) {
            log(`  skipped a photo: the same photo as ${copyOf.id}, already saved`);
            skipped++;
            continue;
          }
          const id = newCandidateId(outDir, list);
          const preview = `${id}.preview.jpg`;
          writeFileSync(join(outDir, preview), got.bytes, { flag: "wx" }); // "wx": never overwrite a file
          const candidate: Candidate = {
            id,
            file: `${id}.jpg`,
            preview,
            answer,
            width: found.width,
            height: found.height,
            credit: found.credit,
            title: found.title,
            fingerprint: got.print,
            source: found.source,
            sourceId: found.sourceId,
            originalUrl: found.originalUrl,
            ...(found.sha1 === undefined ? {} : { sha1: found.sha1 }),
            ...(found.source === "openverse" ? { openverseId: found.sourceId } : {}),
          };
          list.push(candidate);
          writeCandidates(outDir, list);
          seen.add(`${found.source}:${found.sourceId}`);
          saved.push(candidate);
          kept++;
          log(`"${answer}": saved ${id} (original ${found.width}×${found.height}, ${found.credit.license})`);
        }
      }
      if (result.last) break;
    }
    if (kept < perAnswer) log(`"${answer}": found ${kept} of ${perAnswer}; try another wording, or more --pages`);
  }
  return { saved, skipped, failed, stopped: http.stopped() };
}
