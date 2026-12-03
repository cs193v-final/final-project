// Spec for looking up Commons files (#327): the original's real size and a
// thumbnail link, many files per request. All HTTP is mocked.
import { describe, expect, it, vi } from "vitest";

import { commonsFiles, imageInfoUrl, MAX_PER_REQUEST, pageIdOf, parseImageInfo, PREVIEW_WIDTH } from "./commons.ts";
import { createHttp, type Fetch } from "./http.ts";

/** One page of an `imageinfo` answer, shaped like Commons' (formatversion=2). */
const page = (pageid: number, extra: Record<string, unknown> = {}) => ({
  pageid,
  title: `File:Giraffe ${pageid}.jpg`,
  imageinfo: [
    {
      width: 5000,
      height: 3333,
      size: 8_000_000,
      mime: "image/jpeg",
      sha1: "2F457D890013083F0E451F42B1D8B008F8B103DA",
      url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Giraffe_${pageid}.jpg`,
      thumburl: `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Giraffe_${pageid}.jpg/1280px-Giraffe_${pageid}.jpg`,
      ...extra,
    },
  ],
});

describe("pageIdOf", () => {
  it("reads the page id from the Commons address Openverse links", () => {
    expect(pageIdOf("https://commons.wikimedia.org/w/index.php?curid=1810579")).toBe(1810579);
    expect(pageIdOf("https://commons.wikimedia.org/wiki/File:Giraffe.jpg")).toBeNull();
    expect(pageIdOf("https://www.flickr.com/photos/x/1?curid=5")).toBeNull();
    expect(pageIdOf("not a url")).toBeNull();
  });
});

describe("imageInfoUrl", () => {
  it("asks for size, type, SHA-1, the original and a 1,280 px thumbnail, for several pages at once", () => {
    const url = new URL(imageInfoUrl([1, 2, 3]));
    expect(url.origin + url.pathname).toBe("https://commons.wikimedia.org/w/api.php");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ action: "query", prop: "imageinfo", iiprop: "url|size|mime|sha1", iiurlwidth: String(PREVIEW_WIDTH), pageids: "1|2|3", formatversion: "2" });
    expect(PREVIEW_WIDTH).toBe(1280); // a standard Wikimedia thumbnail size, so usually cached
  });
});

describe("parseImageInfo", () => {
  it("keeps complete files, lowercasing the SHA-1, and leaves out missing or incomplete pages", () => {
    const files = parseImageInfo({ query: { pages: [page(1), { pageid: 2, missing: true }, page(3, { thumburl: undefined }), { pageid: 4, title: "x" }] } });
    expect([...files.keys()]).toEqual([1]);
    expect(files.get(1)).toMatchObject({ width: 5000, height: 3333, mime: "image/jpeg", sha1: "2f457d890013083f0e451f42b1d8b008f8b103da" });
    expect(parseImageInfo(null).size).toBe(0);
    expect(parseImageInfo({ error: "x" }).size).toBe(0);
  });
});

describe("commonsFiles", () => {
  it("looks up to 50 files per request, and each page id once", async () => {
    const asked: string[][] = [];
    const fetchFn = vi.fn<Fetch>(async (url) => {
      const ids = new URL(url).searchParams.get("pageids")!.split("|");
      asked.push(ids);
      return Response.json({ query: { pages: ids.map((id) => page(Number(id))) } });
    });
    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const { files, failed } = await commonsFiles([...ids, 1, 2], createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} }));
    expect(asked.map((a) => a.length)).toEqual([MAX_PER_REQUEST, MAX_PER_REQUEST, 20]);
    expect(files.size).toBe(120);
    expect(failed).toBe(0);
  });

  it("counts the files of a failed request, for the caller to report", async () => {
    const fetchFn = vi.fn<Fetch>(async () => new Response("", { status: 404 }));
    const { files, failed } = await commonsFiles([1, 2], createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} }));
    expect(files.size).toBe(0);
    expect(failed).toBe(2);
  });
});
