// Spec for the local review server (#180): it serves the page, the theme's
// candidates and previews, saves decisions, and refuses requests that could
// come from another web page (wrong Host or Origin) or reach outside content/.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Suggest } from "../src/images/alternates.ts";
import { createHttp, type Fetch } from "../src/images/http.ts";
import { createHandler } from "./review-images.ts";

let server: Server;
let base: string;
let port: number;
let content: string;

// Suggested alternates (#304) without Wikidata: records what the page asked for.
const asked: { answer: string; acceptedAnswers: readonly string[] }[] = [];
const suggest: Suggest = async (answer, acceptedAnswers) => {
  asked.push({ answer, acceptedAnswers });
  return {
    suggestions: [{ text: "crimson thing", sources: ["wordnet"], flags: [], listed: acceptedAnswers.includes("crimson thing") }],
    wikidataItem: null,
    notes: [],
  };
};

beforeAll(async () => {
  content = mkdtempSync(join(tmpdir(), "review-server-test-"));
  const themeDir = join(content, "candidates", "red-things");
  mkdirSync(themeDir, { recursive: true });
  const photo = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: "#c33" } }).jpeg().toBuffer();
  writeFileSync(join(themeDir, "pz-0000aaaa.jpg"), photo);
  writeFileSync(
    join(themeDir, "candidates.json"),
    JSON.stringify([
      {
        id: "pz-0000aaaa",
        file: "pz-0000aaaa.jpg",
        answer: "red thing",
        width: 2400,
        height: 1800,
        credit: { source: "Jane Doe, via Wikimedia Commons", license: "CC0 1.0", url: "https://commons.example/x" },
        openverseId: "ov-a",
        title: "t",
      },
    ]),
  );
  // Listen on a free port first, then build the handler for that port (it checks Host).
  server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  server.on("request", createHandler({ contentDir: content, port, suggest }));
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(content, { recursive: true, force: true });
});

const json = (body: unknown, origin = base) => ({
  headers: { "Content-Type": "application/json", Origin: origin },
  body: JSON.stringify(body),
});

describe("review server", () => {
  it("serves the page and lists themes with their counts", async () => {
    expect((await fetch(base)).headers.get("content-type")).toMatch(/text\/html/);
    expect(await (await fetch(`${base}/api/themes`)).json()).toEqual([{ slug: "red-things", total: 1, approved: 0, rejected: 0, pending: 1, exported: false }]);
  });

  it("serves a theme's candidates and a smaller preview of each photo", async () => {
    const { candidates } = await (await fetch(`${base}/api/red-things`)).json();
    expect(candidates[0]).toMatchObject({ id: "pz-0000aaaa", review: { status: "pending" } });
    const preview = Buffer.from(await (await fetch(`${base}/img/red-things/pz-0000aaaa.jpg`)).arrayBuffer());
    expect((await sharp(preview).metadata()).width).toBe(1600);
  });

  it("saves a decision", async () => {
    const res = await fetch(`${base}/api/red-things/pz-0000aaaa`, { method: "PUT", ...json({ status: "approved", effect: "swirl" }) });
    expect(res.status).toBe(200);
    const saved = JSON.parse(readFileSync(join(content, "candidates", "red-things", "review.json"), "utf8"));
    expect(saved).toEqual({ "pz-0000aaaa": { status: "approved", effect: "swirl" } });
  });

  it("saves the pack being built, and serves it with the theme", async () => {
    const draft = { title: "Red things", kind: "daily", puzzleIds: ["pz-0000aaaa"] };
    const res = await fetch(`${base}/api/red-things/pack`, { method: "PUT", ...json(draft) });
    expect(res.status).toBe(200);
    expect(await (await fetch(`${base}/api/red-things`)).json()).toMatchObject({ pack: draft, exported: null });
    const bad = await fetch(`${base}/api/red-things/pack`, { method: "PUT", ...json({ title: "x".repeat(300) }) });
    expect(bad.status).toBe(400);
  });

  it("explains a bad decision instead of saving it", async () => {
    const res = await fetch(`${base}/api/red-things/pz-0000aaaa`, { method: "PUT", ...json({ status: "approved" }) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/pick an effect/);
  });

  it("suggests alternates for an answer, given the ones already listed (#304)", async () => {
    asked.length = 0;
    const res = await fetch(`${base}/api/red-things/suggestions`, { method: "POST", ...json({ answer: "red thing", acceptedAnswers: ["crimson thing"] }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      suggestions: [{ text: "crimson thing", sources: ["wordnet"], flags: [], listed: true }],
      wikidataItem: null,
      notes: [],
    });
    expect(asked).toEqual([{ answer: "red thing", acceptedAnswers: ["crimson thing"] }]);
  });

  it("explains a bad suggestion request, and never looks up one from another site's page", async () => {
    asked.length = 0;
    const bad = await fetch(`${base}/api/red-things/suggestions`, { method: "POST", ...json({ answer: "" }) });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/answer/);
    // A lookup reaches Wikidata, so it's a write like any other: same-site only.
    const crossSite = await fetch(`${base}/api/red-things/suggestions`, { method: "POST", ...json({ answer: "red thing" }, "https://evil.example") });
    expect(crossSite.status).toBe(403);
    expect((await fetch(`${base}/api/red-things/suggestions`)).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it("refuses another Host name (DNS rebinding)", async () => {
    // fetch() won't send a custom Host, so use node:http.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get({ host: "127.0.0.1", port, path: "/api/themes", headers: { Host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject);
    });
    expect(status).toBe(403);
  });

  it("refuses writes from another site's page", async () => {
    const res = await fetch(`${base}/api/red-things/pz-0000aaaa`, { method: "PUT", ...json({ status: "rejected" }, "https://evil.example") });
    expect(res.status).toBe(403);
  });

  it("serves the game's effects as browser JavaScript, with .js imports, and never their tests", async () => {
    const res = await fetch(`${base}/effects/index.js`);
    expect(res.headers.get("content-type")).toMatch(/text\/javascript/);
    const js = await res.text();
    expect(js).toContain("export function createEffect");
    expect(js).not.toMatch(/from\s+["']\.\/[a-z-]+\.ts["']/u);
    expect(js).toMatch(/from\s+["']\.\/pixelate\.js["']/u);
    for (const path of ["/effects/effects.test.js", "/effects/..%2Fpuzzles.js", "/effects/nope.js", "/effects/index.ts"]) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(404);
    }
  });

  it("serves effects that draw exactly the frames the game's TypeScript draws", async () => {
    // Save every served module, import the served index.js, and compare a frame of each effect.
    const dir = mkdtempSync(join(tmpdir(), "served-effects-"));
    try {
      const names = readdirSync(join(import.meta.dirname, "../src/game/effects"))
        .filter((f) => f.endsWith(".ts") && !f.includes(".test."))
        .map((f) => f.slice(0, -3));
      for (const name of names) writeFileSync(join(dir, `${name}.js`), await (await fetch(`${base}/effects/${name}.js`)).text());
      const served = await import(pathToFileURL(join(dir, "index.js")).href);
      const original = await import("../src/game/effects/index.ts");
      const width = 40, height = 30;
      const data = new Uint8ClampedArray(width * height * 4).map((_, i) => (i * 37) % 251);
      const options = { focus: { x: 0.3, y: 0.6 }, seed: "pz-0000aaaa" };
      for (const effect of Object.keys(original.EFFECT_SETUPS)) {
        const a = original.createEffect(effect as never, { width, height, data }, options)(0.4);
        const b = served.createEffect(effect, { width, height, data }, options)(0.4);
        expect(Buffer.from(b).equals(Buffer.from(a)), effect).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses paths outside a theme folder, and file names that aren't candidates", async () => {
    for (const path of ["/api/..%2F..%2Fetc", "/img/red-things/..%2Fcandidates.json", "/img/red-things/candidates.json", "/api/RED"]) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(404);
    }
  });
});

describe("review server, with previews only (#327)", () => {
  let server2: Server;
  let base2: string;
  let content2: string;
  let themeDir: string;
  const ORIGINAL_URL = (id: string) => `https://upload.wikimedia.org/wikipedia/commons/a/ab/${id}.jpg`;
  let original: Buffer;
  const fetchFn = vi.fn<Fetch>(async (url) => (url.startsWith("https://upload.wikimedia.org/") ? new Response(new Uint8Array(original), { status: 200 }) : new Response("", { status: 404 })));

  const candidate = (id: string) => ({
    id,
    file: `${id}.jpg`,
    preview: `${id}.preview.jpg`,
    answer: "giraffe",
    width: 3200,
    height: 2000,
    credit: { source: "Jane Doe, via Wikimedia Commons", license: "CC0 1.0", url: "https://commons.wikimedia.org/w/index.php?curid=1" },
    title: "t",
    source: "openverse",
    sourceId: `ov-${id}`,
    openverseId: `ov-${id}`,
    originalUrl: ORIGINAL_URL(id),
  });

  beforeAll(async () => {
    original = await sharp({ create: { width: 3200, height: 2000, channels: 3, background: "#c93" } }).jpeg().toBuffer();
    content2 = mkdtempSync(join(tmpdir(), "review-server-previews-"));
    themeDir = join(content2, "candidates", "giraffes");
    mkdirSync(themeDir, { recursive: true });
    const ids = ["pz-0000cccc", "pz-0000dddd", "pz-0000eeee"];
    const preview = await sharp({ create: { width: 1280, height: 800, channels: 3, background: "#c93" } }).jpeg().toBuffer();
    for (const id of ids) writeFileSync(join(themeDir, `${id}.preview.jpg`), preview);
    writeFileSync(join(themeDir, "candidates.json"), JSON.stringify(ids.map(candidate)));
    server2 = createServer();
    await new Promise<void>((resolve) => server2.listen(0, "127.0.0.1", resolve));
    const p = (server2.address() as AddressInfo).port;
    server2.on("request", createHandler({ contentDir: content2, port: p, http: createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} }), log: () => {} }));
    base2 = `http://127.0.0.1:${p}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server2.close(resolve));
    rmSync(content2, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown) => fetch(`${base2}${path}`, { method: "POST", ...json(body, base2) });

  it("shows the saved preview while the original isn't downloaded", async () => {
    const res = await fetch(`${base2}/img/giraffes/pz-0000cccc.jpg`);
    expect(res.status).toBe(200);
    expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(1280);
    expect((await fetch(`${base2}/full/giraffes/pz-0000cccc.jpg`)).status).toBe(404); // not downloaded yet
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("downloads the original when asked for full size, once, and serves it as it is", async () => {
    const res = await post("/api/giraffes/pz-0000cccc/original", {});
    expect(await res.json()).toEqual({ ok: true, result: "downloaded", url: "/full/giraffes/pz-0000cccc.jpg" });
    const full = await fetch(`${base2}/full/giraffes/pz-0000cccc.jpg`);
    expect(full.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await full.arrayBuffer())).toEqual(original);
    expect(await (await post("/api/giraffes/pz-0000cccc/original", {})).json()).toMatchObject({ result: "here" });
    expect(fetchFn.mock.calls.filter(([url]) => url === ORIGINAL_URL("pz-0000cccc"))).toHaveLength(1);
    // The card now shows a preview made from the original.
    expect((await sharp(Buffer.from(await (await fetch(`${base2}/img/giraffes/pz-0000cccc.jpg`)).arrayBuffer())).metadata()).width).toBe(1600);
  });

  it("refuses a full-size request for a photo that isn't a candidate, or from another site", async () => {
    expect((await post("/api/giraffes/pz-ffffffff/original", {})).status).toBe(404);
    const cross = await fetch(`${base2}/api/giraffes/pz-0000cccc/original`, { method: "POST", ...json({}, "https://evil.example") });
    expect(cross.status).toBe(403);
  });

  it("starts downloading the original in the background when a photo is approved", async () => {
    const res = await fetch(`${base2}/api/giraffes/pz-0000dddd`, { method: "PUT", ...json({ status: "approved", effect: "zoom" }, base2) });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(readdirSync(themeDir)).toContain("pz-0000dddd.jpg"));
  });

  it("downloads any original still missing when exporting", async () => {
    await fetch(`${base2}/api/giraffes/pz-0000eeee`, { method: "PUT", ...json({ status: "rejected" }, base2) }); // not approved: nothing fetched
    await fetch(`${base2}/api/giraffes/pz-0000eeee`, { method: "PUT", ...json({ status: "approved", effect: "tiles" }, base2) });
    const res = await post("/api/giraffes/export", { title: "Giraffes", theme: "Giraffes", kind: "daily", puzzleIds: ["pz-0000eeee"] });
    expect(res.status).toBe(200);
    const { packId } = await res.json();
    expect(readdirSync(join(content2, "photos", packId))).toEqual(["pz-0000eeee.jpg"]);
  });
});
