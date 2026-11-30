// Spec for full-size originals (#327): downloaded only when needed, once,
// checked before they're kept, and copied from another theme rather than
// downloaded again. All HTTP is mocked; answers are practice-pack ones.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHttp, type Fetch } from "./http.ts";
import type { Candidate } from "./openverse.ts";
import { createOriginals, ensureOriginal, fetchApprovedOriginals } from "./originals.ts";
import { saveReview } from "./review.ts";

const ORIGINAL = await sharp({ create: { width: 3200, height: 2000, channels: 3, background: "#c93" } }).jpeg().toBuffer();
const SMALL = await sharp({ create: { width: 1280, height: 800, channels: 3, background: "#c93" } }).jpeg().toBuffer();
const sha1 = (b: Buffer) => createHash("sha1").update(b).digest("hex");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const candidate = (id: string, extra: Partial<Candidate> = {}): Candidate => ({
  id,
  file: `${id}.jpg`,
  preview: `${id}.preview.jpg`,
  answer: "giraffe",
  width: 3200,
  height: 2000,
  credit: { source: "Jane Doe, via Wikimedia Commons", license: "CC BY-SA 4.0, cropped" },
  title: "",
  source: "openverse",
  sourceId: `ov-${id}`,
  openverseId: `ov-${id}`,
  originalUrl: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${id}.jpg`,
  sha1: sha1(ORIGINAL),
  ...extra,
});

/** content/candidates/<theme>/ holding these candidates (previews only). */
function theme(list: Candidate[], name = "giraffes", root = mkdtempSync(join(tmpdir(), "originals-test-"))) {
  if (!dirs.includes(root)) dirs.push(root);
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "candidates.json"), JSON.stringify(list));
  for (const c of list) writeFileSync(join(dir, c.preview!), SMALL);
  return { root, dir };
}

const web = (files: Record<string, Buffer>) => vi.fn<Fetch>(async (url) => (files[url] ? new Response(new Uint8Array(files[url]), { status: 200 }) : new Response("", { status: 404 })));
const httpWith = (fetchFn: Fetch) => createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} });

describe("ensureOriginal", () => {
  it("downloads the original once, then uses the file it saved", async () => {
    const c = candidate("pz-0000aaaa");
    const { dir } = theme([c]);
    const fetchFn = web({ [c.originalUrl!]: ORIGINAL });
    expect(await ensureOriginal(dir, c, httpWith(fetchFn))).toBe("downloaded");
    expect(readFileSync(join(dir, c.file))).toEqual(ORIGINAL);
    expect(await ensureOriginal(dir, c, httpWith(fetchFn))).toBe("here");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("copies it from another theme that already has it, instead of downloading it again", async () => {
    const c = candidate("pz-0000aaaa");
    const { root, dir: first } = theme([c], "giraffes");
    writeFileSync(join(first, c.file), ORIGINAL);
    const again = candidate("pz-0000bbbb", { sourceId: c.sourceId, openverseId: c.openverseId });
    const { dir: second } = theme([again], "tall-animals", root);
    const fetchFn = web({});
    expect(await ensureOriginal(second, again, httpWith(fetchFn))).toBe("copied");
    expect(readFileSync(join(second, again.file))).toEqual(ORIGINAL);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refuses a download that doesn't match Commons' SHA-1, and keeps nothing", async () => {
    const c = candidate("pz-0000aaaa", { sha1: "0".repeat(40) });
    const { dir } = theme([c]);
    await expect(ensureOriginal(dir, c, httpWith(web({ [c.originalUrl!]: ORIGINAL })))).rejects.toThrow(/checksum/u);
    expect(existsSync(join(dir, c.file))).toBe(false);
  });

  it("refuses an original that turns out narrower than the minimum", async () => {
    const c = candidate("pz-0000aaaa", { sha1: sha1(SMALL) });
    const { dir } = theme([c]);
    await expect(ensureOriginal(dir, c, httpWith(web({ [c.originalUrl!]: SMALL })))).rejects.toThrow(/really 1280 px wide, under 3000/u);
    expect(existsSync(join(dir, c.file))).toBe(false);
  });

  it("says when it couldn't download, so a person can try again", async () => {
    const c = candidate("pz-0000aaaa");
    const { dir } = theme([c]);
    await expect(ensureOriginal(dir, c, httpWith(web({})))).rejects.toThrow(/couldn't download the full-size photo \(HTTP 404\)/u);
  });

  it("leaves candidates saved before two-stage downloads alone: their original is already there", async () => {
    const old: Candidate = { id: "pz-0000cccc", file: "pz-0000cccc.jpg", answer: "giraffe", width: 3200, height: 2000, credit: { source: "x", license: "CC0 1.0" }, openverseId: "ov-c", title: "" };
    const root = mkdtempSync(join(tmpdir(), "originals-test-"));
    dirs.push(root);
    const dir = join(root, "giraffes");
    mkdirSync(dir);
    writeFileSync(join(dir, "candidates.json"), JSON.stringify([old]));
    writeFileSync(join(dir, old.file), ORIGINAL);
    const fetchFn = web({});
    expect(await ensureOriginal(dir, old, httpWith(fetchFn))).toBe("here");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("createOriginals", () => {
  it("never downloads the same photo twice at once (approve, then export straight away)", async () => {
    const c = candidate("pz-0000aaaa");
    const { dir } = theme([c]);
    const fetchFn = web({ [c.originalUrl!]: ORIGINAL });
    const originals = createOriginals(httpWith(fetchFn));
    const results = await Promise.all([originals.ensure(dir, c), originals.ensure(dir, c)]);
    expect(results).toEqual(["downloaded", "downloaded"]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("fetchApprovedOriginals", () => {
  it("downloads the originals of approved photos only", async () => {
    const [a, b, c] = [candidate("pz-0000aaaa"), candidate("pz-0000bbbb"), candidate("pz-0000cccc")];
    const { dir } = theme([a!, b!, c!]);
    saveReview(dir, a!.id, { status: "approved", effect: "zoom" });
    saveReview(dir, b!.id, { status: "rejected" });
    const fetchFn = web({ [a!.originalUrl!]: ORIGINAL, [b!.originalUrl!]: ORIGINAL, [c!.originalUrl!]: ORIGINAL });
    const summary = await fetchApprovedOriginals(dir, createOriginals(httpWith(fetchFn)));
    expect(summary).toEqual({ downloaded: 1, copied: 0, here: 0, failed: [] });
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([a!.originalUrl]);
  });

  it("lists the ones it couldn't fetch", async () => {
    const a = candidate("pz-0000aaaa");
    const { dir } = theme([a]);
    saveReview(dir, a.id, { status: "approved", effect: "zoom" });
    const summary = await fetchApprovedOriginals(dir, createOriginals(httpWith(web({}))));
    expect(summary.failed).toEqual([{ id: a.id, error: expect.stringMatching(/HTTP 404/u) }]);
  });
});
