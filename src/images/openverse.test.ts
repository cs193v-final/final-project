// Spec for the image picker's first step (#179): which Openverse results are
// kept, how they're credited and named, and how finding behaves: previews
// and details only, never an original (#327). All HTTP is mocked; no test
// touches the network. Answers are practice-pack ones.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHttp } from "./http.ts";
import type { NasaItem } from "./nasa.ts";
import {
  creditFor,
  fetchWithBackoff,
  findCandidates,
  fingerprintDistance,
  licenseLabel,
  newPuzzleId,
  readCandidates,
  searchUrl,
  skipReason,
  themeSlug,
  USER_AGENT,
  type Fetch,
  type FindOptions,
  type OpenverseImage,
} from "./openverse.ts";

const photo = (extra: Partial<OpenverseImage> = {}): OpenverseImage => ({
  id: "ov-1",
  title: "A photo of the answer",
  url: "https://images.example.com/full/ov-1.jpg",
  foreign_landing_url: "https://photos.example.com/ov-1",
  creator: "Jane Doe",
  license: "by-sa",
  license_version: "4.0",
  provider: "flickr",
  source: "flickr",
  width: 4000,
  height: 3000,
  mature: false,
  unstable__sensitivity: [],
  ...extra,
});

describe("license filter", () => {
  it.each(["cc0", "pdm", "by", "by-sa"])("keeps %s", (license) => {
    expect(skipReason(photo({ license }), 3000)).toBeNull();
  });

  it.each(["by-nc", "by-nd", "by-nc-sa", "by-nc-nd", "sampling+", "nc-sampling+", "unknown", undefined, ""])(
    "drops %j (no NC, ND or unknown licenses: cropping is a change)",
    (license) => {
      expect(skipReason(photo({ license }), 3000)).toMatch(/isn't allowed/);
    },
  );

  it("asks Openverse for the allowed licenses, from Wikimedia Commons (full-size originals), never mature results", () => {
    const url = new URL(searchUrl("some answer", 2));
    expect(url.origin + url.pathname).toBe("https://api.openverse.org/v1/images/");
    expect(url.searchParams.get("q")).toBe("some answer");
    expect(url.searchParams.get("license")).toBe("cc0,pdm,by,by-sa");
    expect(url.searchParams.get("source")).toBe("wikimedia");
    expect(url.searchParams.get("mature")).toBe("false");
    expect(url.searchParams.get("page")).toBe("2");
  });
});

describe("other filters", () => {
  it("drops photos under the minimum width, or with no width", () => {
    expect(skipReason(photo({ width: 2999 }), 3000)).toMatch(/under 3000 px/);
    expect(skipReason(photo({ width: undefined }), 3000)).toMatch(/under 3000 px/);
    expect(skipReason(photo({ width: 3000 }), 3000)).toBeNull();
  });

  it("drops files that aren't JPEG photos (drawings and diagrams)", () => {
    expect(skipReason(photo({ filetype: "svg" }), 3000)).toMatch(/not a photo/);
    expect(skipReason(photo({ filetype: "png" }), 3000)).toMatch(/not a photo/);
    expect(skipReason(photo({ filetype: "JPG" }), 3000)).toBeNull();
  });

  it("drops mature or sensitive photos", () => {
    expect(skipReason(photo({ mature: true }), 3000)).toMatch(/mature/);
    expect(skipReason(photo({ unstable__sensitivity: ["user_reported_sensitive"] }), 3000)).toMatch(/sensitive/);
  });

  it("drops a CC BY or BY-SA photo with no creator to credit, but not a CC0 one", () => {
    expect(skipReason(photo({ license: "by", creator: "" }), 3000)).toMatch(/credited/);
    expect(skipReason(photo({ license: "by-sa", creator: undefined }), 3000)).toMatch(/credited/);
    expect(skipReason(photo({ license: "cc0", creator: undefined }), 3000)).toBeNull();
  });

  it("drops results with no image URL or no page to link to", () => {
    expect(skipReason(photo({ url: undefined }), 3000)).toMatch(/no id or image URL/);
    expect(skipReason(photo({ foreign_landing_url: "" }), 3000)).toMatch(/credited/);
  });
});

describe("credits", () => {
  it("marks CC BY and BY-SA photos as cropped, since the game shows crops", () => {
    expect(licenseLabel("by-sa", "4.0")).toBe("CC BY-SA 4.0, cropped");
    expect(licenseLabel("by", "2.0")).toBe("CC BY 2.0, cropped");
  });

  it("names public-domain licenses without 'cropped'", () => {
    expect(licenseLabel("cc0", "1.0")).toBe("CC0 1.0");
    expect(licenseLabel("pdm", "1.0")).toBe("Public Domain Mark 1.0");
    expect(licenseLabel("cc0", null)).toBe("CC0");
  });

  it("credits the creator and the site, and links the photo's page", () => {
    expect(creditFor(photo())).toEqual({
      source: "Jane Doe, via Flickr",
      license: "CC BY-SA 4.0, cropped",
      url: "https://photos.example.com/ov-1",
    });
    expect(creditFor(photo({ source: "wikimedia", license: "cc0", license_version: "1.0", creator: undefined }))).toEqual({
      source: "Wikimedia Commons",
      license: "CC0 1.0",
      url: "https://photos.example.com/ov-1",
    });
  });
});

describe("fingerprintDistance", () => {
  it("counts the bits that differ", () => {
    expect(fingerprintDistance("0000000000000000", "0000000000000000")).toBe(0);
    expect(fingerprintDistance("0000000000000000", "000000000000000f")).toBe(4);
    expect(fingerprintDistance("ffffffffffffffff", "0000000000000000")).toBe(64);
  });
});

describe("names", () => {
  it("names files with random pz- ids, like the content's", () => {
    const ids = new Set(Array.from({ length: 50 }, newPuzzleId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^pz-[0-9a-f]{8}$/u);
  });

  it("turns a theme into a safe folder name", () => {
    expect(themeSlug("Things in a Kitchen!")).toBe("things-in-a-kitchen");
    expect(() => themeSlug("!!!")).toThrow(/--theme/);
  });
});

describe("fetchWithBackoff", () => {
  const response = (status: number, headers: Record<string, string> = {}) => new Response(status === 200 ? "{}" : "", { status, headers });

  it("sends the project's User-Agent", async () => {
    const fetchFn = vi.fn<Fetch>().mockResolvedValue(response(200));
    await fetchWithBackoff("https://x.example", fetchFn, vi.fn());
    expect(fetchFn).toHaveBeenCalledWith("https://x.example", { headers: { "User-Agent": USER_AGENT } });
    expect(USER_AGENT).not.toMatch(/@/u); // no personal email
  });

  it("waits and retries on 429, using Retry-After when given, else 2, 4, 8 s", async () => {
    const fetchFn = vi
      .fn<Fetch>()
      .mockResolvedValueOnce(response(429, { "retry-after": "7" }))
      .mockResolvedValueOnce(response(429))
      .mockResolvedValueOnce(response(503))
      .mockResolvedValueOnce(response(200));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const result = await fetchWithBackoff("https://x.example", fetchFn, sleep);
    expect(result.status).toBe(200);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([7000, 4000, 8000]);
  });

  it("gives up after the retries and returns the last response", async () => {
    const fetchFn = vi.fn<Fetch>().mockResolvedValue(response(429));
    const sleep = vi.fn().mockResolvedValue(undefined);
    expect((await fetchWithBackoff("https://x.example", fetchFn, sleep, 2)).status).toBe(429);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("doesn't retry other errors", async () => {
    const fetchFn = vi.fn<Fetch>().mockResolvedValue(response(404));
    const sleep = vi.fn();
    expect((await fetchWithBackoff("https://x.example", fetchFn, sleep)).status).toBe(404);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("findCandidates", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A small photo with its own blocky pattern, so no two calls look alike (the
   * duplicate check). Seeded, so a test sees the same pixels on every run.
   */
  let seed = 1;
  const jpeg = (width = 128, height = 85) => {
    let state = seed++ * 0x9e3779b9;
    const random = () => {
      // mulberry32
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const small = Buffer.from(Array.from({ length: 16 * 10 * 3 }, () => Math.floor(random() * 256)));
    return sharp(small, { raw: { width: 16, height: 10, channels: 3 } }).resize(width, height, { kernel: "nearest" }).jpeg().toBuffer();
  };

  /**
   * A checkerboard on the fingerprint's own 9×8 grid, scaled by whole blocks.
   * Every pair of neighbours differs by 190 levels, so resizing or
   * recompressing it can't flip a fingerprint bit: a reliable "same photo".
   * `invert` flips every bit: a reliably different one.
   */
  const checkerboard = (scale: number, invert = false) => {
    const px = Buffer.alloc(9 * 8 * 3);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 9; x++) px.fill(((x + y) % 2 === 0) !== invert ? 220 : 30, (y * 9 + x) * 3, (y * 9 + x) * 3 + 3);
    }
    return sharp(px, { raw: { width: 9, height: 8, channels: 3 } }).resize(9 * scale, 8 * scale, { kernel: "nearest" }).jpeg().toBuffer();
  };

  const original = (n: number) => `https://upload.wikimedia.org/wikipedia/commons/a/ab/Giraffe_${n}.jpg`;
  const thumb = (n: number) => `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Giraffe_${n}.jpg/1280px-Giraffe_${n}.jpg`;

  /** An Openverse result for Commons page `n`. */
  const commonsPhoto = (n: number, extra: Partial<OpenverseImage> = {}) =>
    photo({ id: `ov-${n}`, url: original(n), foreign_landing_url: `https://commons.wikimedia.org/w/index.php?curid=${n}`, source: "wikimedia", provider: "wikimedia", ...extra });

  type Web = {
    openverse?: Record<string, OpenverseImage[][]>; // search pages by answer
    commons?: Record<number, { width: number; height: number; mime?: string }>; // the originals' real details
    files?: Record<string, Buffer | number>; // image bytes by URL, or an HTTP status
    nasa?: Record<string, NasaItem[][]>;
    nasaMeta?: Record<string, Record<string, unknown>>; // metadata.json by URL
  };

  /** A fake Openverse, Commons, Wikimedia and NASA. */
  function fakeWeb(web: Web) {
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      const u = new URL(url);
      if (u.host === "api.openverse.org") {
        const list = web.openverse?.[u.searchParams.get("q")!] ?? [];
        return Response.json({ results: list[Number(u.searchParams.get("page")) - 1] ?? [], page_count: list.length });
      }
      if (u.host === "commons.wikimedia.org") {
        const pages = u.searchParams.get("pageids")!.split("|").map(Number).map((id) => {
          const info = web.commons?.[id];
          if (info === undefined) return { pageid: id, missing: true };
          return { pageid: id, title: `File:Giraffe ${id}.jpg`, imageinfo: [{ size: 5_000_000, mime: "image/jpeg", sha1: `${id}`.padStart(40, "0"), url: original(id), thumburl: thumb(id), ...info }] };
        });
        return Response.json({ query: { pages } });
      }
      if (u.host === "images-api.nasa.gov") {
        const list = web.nasa?.[u.searchParams.get("q")!] ?? [];
        const page = Number(u.searchParams.get("page"));
        return Response.json({ collection: { items: list[page - 1] ?? [], links: page < list.length ? [{ rel: "next" }] : [] } });
      }
      const meta = web.nasaMeta?.[url];
      if (meta !== undefined) return Response.json(meta);
      const file = web.files?.[url];
      if (typeof file === "number") return new Response("", { status: file });
      return file ? new Response(new Uint8Array(file), { status: 200 }) : new Response("", { status: 404 });
    };
    return { fetchFn, calls };
  }

  /** content/candidates/ with a fresh theme folder in it. */
  function options(fetchFn: (url: string) => Promise<Response>, extra: Partial<FindOptions> = {}, theme = "giraffes"): FindOptions & { waits: number[] } {
    const root = mkdtempSync(join(tmpdir(), "find-images-test-"));
    dirs.push(root);
    const waits: number[] = [];
    let t = 0;
    const http = createHttp({ fetch: fetchFn, sleep: async (ms) => { waits.push(ms); t += ms; }, now: () => t, log: () => {}, pauseMs: 0 });
    return { answers: ["giraffe"], outDir: join(root, theme), perAnswer: 2, minWidth: 3000, maxPages: 3, http, log: () => {}, waits, ...extra };
  }

  it("saves a preview and the original's details for each kept photo, and never downloads an original", async () => {
    const { fetchFn, calls } = fakeWeb({
      openverse: {
        giraffe: [
          [
            commonsPhoto(1, { title: "Giraffe at sunset" }),
            commonsPhoto(2, { license: "by-nc" }),
            commonsPhoto(3, { width: 1200 }),
          ],
          [commonsPhoto(4, { license: "cc0", license_version: "1.0" })],
        ],
      },
      commons: { 1: { width: 5000, height: 3333 }, 2: { width: 5000, height: 3333 }, 3: { width: 1200, height: 800 }, 4: { width: 4000, height: 3000 } },
      files: { [thumb(1)]: await jpeg(), [thumb(4)]: await jpeg() },
    });
    const opts = options(fetchFn);
    const { saved, skipped, failed } = await findCandidates(opts);

    expect(saved.map((c) => c.sourceId)).toEqual(["ov-1", "ov-4"]);
    expect(skipped).toBe(2);
    expect(failed).toBe(0);
    expect(calls.some((url) => url.startsWith("https://upload.wikimedia.org/"))).toBe(false); // no originals
    const files = readdirSync(opts.outDir).filter((f) => f !== "candidates.json").sort();
    expect(files).toEqual(saved.map((c) => c.preview).sort());
    for (const file of files) {
      expect(file).toMatch(/^pz-[0-9a-f]{8}\.preview\.jpg$/u);
      expect(file).not.toMatch(/giraffe|sunset/iu);
    }
    const [first, second] = readCandidates(opts.outDir);
    expect(first).toMatchObject({
      answer: "giraffe",
      file: `${first!.id}.jpg`, // where the original goes, once it's needed
      preview: `${first!.id}.preview.jpg`,
      width: 5000, // the original's, from Commons (Openverse said 4000)
      height: 3333,
      source: "openverse",
      sourceId: "ov-1",
      openverseId: "ov-1",
      originalUrl: original(1),
      sha1: "1".padStart(40, "0"),
      credit: { license: "CC BY-SA 4.0, cropped" },
    });
    expect(second!.credit.license).toBe("CC0 1.0");
  });

  it("checks the original's real width on Commons, since Openverse's numbers can be wrong, before downloading anything", async () => {
    const { fetchFn, calls } = fakeWeb({ openverse: { giraffe: [[commonsPhoto(1, { width: 5000 })]] }, commons: { 1: { width: 2000, height: 1333 } }, files: { [thumb(1)]: await jpeg() } });
    const opts = options(fetchFn);
    const { saved, skipped } = await findCandidates(opts);
    expect(saved).toEqual([]);
    expect(skipped).toBe(1);
    expect(calls.some((url) => url.includes("wikimedia.org/wikipedia"))).toBe(false); // not even the preview
  });

  it("looks up a whole search page on Commons in one request", async () => {
    const { fetchFn, calls } = fakeWeb({
      openverse: { giraffe: [[commonsPhoto(1), commonsPhoto(2), commonsPhoto(3)], [commonsPhoto(4), commonsPhoto(5)]] },
      commons: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { width: 4000, height: 3000 }])),
      files: Object.fromEntries(await Promise.all([1, 2, 3, 4, 5].map(async (n) => [thumb(n), await jpeg()] as const))),
    });
    await findCandidates(options(fetchFn, { perAnswer: 5 }));
    const lookups = calls.filter((url) => url.startsWith("https://commons.wikimedia.org/"));
    expect(lookups.map((url) => new URL(url).searchParams.get("pageids"))).toEqual(["1|2|3", "4|5"]);
  });

  it("skips a preview that isn't an image", async () => {
    const { fetchFn } = fakeWeb({ openverse: { giraffe: [[commonsPhoto(1)]] }, commons: { 1: { width: 4000, height: 3000 } }, files: { [thumb(1)]: Buffer.from("<html>not a photo</html>") } });
    expect((await findCandidates(options(fetchFn))).saved).toEqual([]);
  });

  it("adds to an earlier run without saving the same photo twice", async () => {
    const { fetchFn } = fakeWeb({
      openverse: { giraffe: [[commonsPhoto(1), commonsPhoto(2)]] },
      commons: { 1: { width: 4000, height: 3000 }, 2: { width: 4000, height: 3000 } },
      files: { [thumb(1)]: await jpeg(), [thumb(2)]: await jpeg() },
    });
    const opts = options(fetchFn, { perAnswer: 1 });
    await findCandidates(opts);
    await findCandidates(opts);
    expect(readCandidates(opts.outDir).map((c) => c.sourceId)).toEqual(["ov-1", "ov-2"]);
  });

  it("sends search requests one at a time with a pause between them, and stops at --pages", async () => {
    const { fetchFn, calls } = fakeWeb({ openverse: { giraffe: [[], [], [], [], []].map(() => [commonsPhoto(1, { license: "by-nd" })]) } });
    const root = mkdtempSync(join(tmpdir(), "find-images-test-"));
    dirs.push(root);
    const waits: number[] = [];
    let t = 0;
    const http = createHttp({ fetch: fetchFn, sleep: async (ms) => { waits.push(ms); t += ms; }, now: () => t, log: () => {}, pauseMs: 1500 });
    await findCandidates({ answers: ["giraffe"], outDir: join(root, "giraffes"), perAnswer: 2, minWidth: 3000, maxPages: 3, http, log: () => {} });
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([1500, 1500]);
  });

  it("skips a copy of a photo already saved under another file, even resized or recompressed", async () => {
    const first = await checkerboard(32); // 288×256
    const resized = await sharp(first).resize(225, 200).jpeg({ quality: 60 }).toBuffer();
    const { fetchFn } = fakeWeb({
      openverse: { giraffe: [[commonsPhoto(1), commonsPhoto(2), commonsPhoto(3)]] },
      commons: { 1: { width: 4000, height: 2500 }, 2: { width: 3200, height: 2000 }, 3: { width: 3200, height: 2000 } },
      files: { [thumb(1)]: first, [thumb(2)]: resized, [thumb(3)]: await checkerboard(32, true) },
    });
    const lines: string[] = [];
    const opts = options(fetchFn, { perAnswer: 3, log: (line) => lines.push(line) });
    const { saved, skipped } = await findCandidates(opts);
    expect(saved.map((c) => c.sourceId)).toEqual(["ov-1", "ov-3"]);
    expect(skipped).toBe(1);
    expect(lines.some((l) => /the same photo as pz-[0-9a-f]{8}/u.test(l))).toBe(true);
  });

  it("keeps a different crop of the same photo", async () => {
    const first = await jpeg(256, 160);
    const crop = await sharp(first).extract({ left: 0, top: 0, width: 200, height: 125 }).resize(256, 160).jpeg().toBuffer();
    const { fetchFn } = fakeWeb({
      openverse: { giraffe: [[commonsPhoto(1), commonsPhoto(2)]] },
      commons: { 1: { width: 4000, height: 2500 }, 2: { width: 4000, height: 2500 } },
      files: { [thumb(1)]: first, [thumb(2)]: crop },
    });
    expect((await findCandidates(options(fetchFn))).saved.map((c) => c.sourceId)).toEqual(["ov-1", "ov-2"]);
  });

  it("also skips copies of photos an older version saved as full-size files, without fingerprints", async () => {
    const opts = options(async () => new Response("", { status: 404 }));
    mkdirSync(opts.outDir, { recursive: true });
    const old = await jpeg(400, 250);
    writeFileSync(join(opts.outDir, "pz-0000aaaa.jpg"), old);
    const credit = { source: "Jane Doe, via Wikimedia Commons", license: "CC BY-SA 4.0, cropped", url: "https://commons.wikimedia.org/w/index.php?curid=9" };
    writeFileSync(join(opts.outDir, "candidates.json"), JSON.stringify([{ id: "pz-0000aaaa", file: "pz-0000aaaa.jpg", answer: "giraffe", width: 4000, height: 2500, credit, openverseId: "ov-9", title: "" }]));
    const { fetchFn } = fakeWeb({
      openverse: { giraffe: [[commonsPhoto(9), commonsPhoto(1)]] }, // ov-9 is the old one: not even looked up
      commons: { 1: { width: 4000, height: 2500 } },
      files: { [thumb(1)]: await sharp(old).resize(128, 80).jpeg({ quality: 70 }).toBuffer() }, // a re-upload of it
    });
    const { saved } = await findCandidates({ ...opts, http: createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} }) });
    expect(saved).toEqual([]);
    expect(readCandidates(opts.outDir)[0]!.fingerprint).toMatch(/^[0-9a-f]{16}$/u);
  });

  it("copies a photo another theme already saved instead of downloading it again", async () => {
    const opts = options(async () => new Response("", { status: 404 }), {}, "tall-animals");
    const otherTheme = join(opts.outDir, "..", "giraffes");
    mkdirSync(otherTheme, { recursive: true });
    const saved = await jpeg();
    writeFileSync(join(otherTheme, "pz-0000bbbb.preview.jpg"), saved);
    writeFileSync(join(otherTheme, "candidates.json"), JSON.stringify([{ id: "pz-0000bbbb", file: "pz-0000bbbb.jpg", preview: "pz-0000bbbb.preview.jpg", answer: "giraffe", width: 4000, height: 3000, credit: { source: "x", license: "CC0 1.0" }, title: "", source: "openverse", sourceId: "ov-1" }]));
    const { fetchFn, calls } = fakeWeb({ openverse: { giraffe: [[commonsPhoto(1)]] }, commons: { 1: { width: 4000, height: 3000 } } });
    const result = await findCandidates({ ...opts, http: createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} }) });
    expect(result.saved).toHaveLength(1);
    expect(calls.some((url) => url.startsWith("https://thumb.wikimedia.org/"))).toBe(false);
    expect(readFileSync(join(opts.outDir, result.saved[0]!.preview!))).toEqual(saved);
  });

  it("reports photos it couldn't fetch because of rate limits, and a rerun picks them up", async () => {
    const files: Web["files"] = { [thumb(1)]: 429 };
    const { fetchFn } = fakeWeb({ openverse: { giraffe: [[commonsPhoto(1)]] }, commons: { 1: { width: 4000, height: 3000 } }, files });
    const opts = options(fetchFn);
    const first = await findCandidates(opts);
    expect(first).toMatchObject({ saved: [], failed: 1 });
    files[thumb(1)] = await jpeg();
    expect((await findCandidates(opts)).saved.map((c) => c.sourceId)).toEqual(["ov-1"]);
  });

  it("keeps the details list valid JSON after every photo", async () => {
    const { fetchFn } = fakeWeb({ openverse: { giraffe: [[commonsPhoto(1)]] }, commons: { 1: { width: 4000, height: 3000 } }, files: { [thumb(1)]: await jpeg() } });
    const opts = options(fetchFn);
    await findCandidates(opts);
    expect(() => JSON.parse(readFileSync(join(opts.outDir, "candidates.json"), "utf8"))).not.toThrow();
  });

  describe("with --source nasa", () => {
    const base = (id: string) => `https://images-assets.nasa.gov/image/${id}`;
    const nasaItem = (id: string, data: Record<string, unknown> = {}): NasaItem => ({
      href: `${base(id)}/collection.json`,
      data: [{ nasa_id: id, title: "Golden Gate Bridge seen from orbit", media_type: "image", center: "JSC", keywords: ["Golden Gate Bridge"], ...data }],
      links: [
        { href: `${base(id)}/${id}~medium.jpg`, rel: "alternate", width: 1280, height: 853 },
        { href: `${base(id)}/${id}~orig.jpg`, rel: "canonical", width: 5504, height: 3670 },
      ],
    });

    it("saves previews of NASA photos with NASA's credit, after checking each one's copyright, and never the original", async () => {
      const { fetchFn, calls } = fakeWeb({
        nasa: { "Golden Gate Bridge": [[nasaItem("iss-1"), nasaItem("esa-1"), nasaItem("logo-1", { title: "Expedition insignia" })], [nasaItem("iss-2", { photographer: "NASA/Jane Doe" })]] },
        nasaMeta: {
          [`${base("iss-1")}/metadata.json`]: { "EXIF:Copyright": "NASA" },
          [`${base("esa-1")}/metadata.json`]: { "XMP:Rights": "© ESA" },
          [`${base("iss-2")}/metadata.json`]: {},
        },
        files: { [`${base("iss-1")}/iss-1~medium.jpg`]: await jpeg(), [`${base("iss-2")}/iss-2~medium.jpg`]: await jpeg() },
      });
      const opts = options(fetchFn, { answers: ["Golden Gate Bridge"], source: "nasa" });
      const { saved, skipped } = await findCandidates(opts);
      expect(saved.map((c) => c.sourceId)).toEqual(["iss-1", "iss-2"]);
      expect(skipped).toBe(2); // the ESA one and the insignia
      expect(saved[0]).toMatchObject({ source: "nasa", width: 5504, height: 3670, originalUrl: `${base("iss-1")}/iss-1~orig.jpg`, credit: { source: "NASA Johnson Space Center", license: "Public domain (NASA), cropped" } });
      expect(saved[0]!.openverseId).toBeUndefined();
      expect(saved[1]!.credit.source).toBe("NASA/Jane Doe");
      expect(calls.some((url) => url.endsWith("~orig.jpg"))).toBe(false);
      expect(calls.some((url) => url.includes("logo-1"))).toBe(false); // ruled out from the search result alone
    });
  });
});
