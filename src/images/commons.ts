// Wikimedia Commons file details for the image picker (#327): the original's
// real size, type and SHA-1, its URL, and a link to a ready-made thumbnail,
// for up to 50 files in one API request (`imageinfo`). That's how
// `images:find` checks the 3,000 px minimum without downloading anything big,
// and gets the preview it saves instead of the original. Scripts only.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import type { Http } from "./http.ts";

export const COMMONS_API = "https://commons.wikimedia.org/w/api.php";

/**
 * The preview's width: one of Wikimedia's standard thumbnail sizes, so it's
 * usually already in their cache (120–320 KB, against 3–8 MB for an original).
 */
export const PREVIEW_WIDTH = 1280;

/** The API takes up to 50 page ids per request. */
export const MAX_PER_REQUEST = 50;

export type CommonsFile = {
  pageId: number;
  title: string;
  width: number;
  height: number;
  size: number; // bytes
  mime: string;
  sha1: string;
  url: string; // the original
  thumbUrl: string; // about PREVIEW_WIDTH wide
};

/**
 * The Commons page id in a file page's address. Openverse links Commons photos
 * as `https://commons.wikimedia.org/w/index.php?curid=1810579`.
 */
export function pageIdOf(landingUrl: string): number | null {
  try {
    const url = new URL(landingUrl);
    if (url.host !== "commons.wikimedia.org") return null;
    const id = Number(url.searchParams.get("curid"));
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function imageInfoUrl(pageIds: readonly number[], width = PREVIEW_WIDTH): string {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    prop: "imageinfo",
    iiprop: "url|size|mime|sha1",
    iiurlwidth: String(width),
    pageids: pageIds.join("|"),
  });
  return `${COMMONS_API}?${params}`;
}

type Page = { pageid?: unknown; title?: unknown; missing?: unknown; imageinfo?: unknown };

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The files in one `imageinfo` answer, by page id. Pages with anything missing are left out. */
export function parseImageInfo(body: unknown): Map<number, CommonsFile> {
  const files = new Map<number, CommonsFile>();
  const pages = (body as { query?: { pages?: unknown } } | null)?.query?.pages;
  if (!Array.isArray(pages)) return files;
  for (const page of pages as Page[]) {
    const info = Array.isArray(page.imageinfo) ? (page.imageinfo[0] as Record<string, unknown> | undefined) : undefined;
    if (page.missing !== undefined || info === undefined || !num(page.pageid) || !str(page.title)) continue;
    if (!num(info.width) || !num(info.height) || !num(info.size) || !str(info.mime) || !str(info.sha1) || !str(info.url) || !str(info.thumburl)) continue;
    files.set(page.pageid, {
      pageId: page.pageid,
      title: page.title,
      width: info.width,
      height: info.height,
      size: info.size,
      mime: info.mime,
      sha1: info.sha1.toLowerCase(),
      url: info.url,
      thumbUrl: info.thumburl,
    });
  }
  return files;
}

/**
 * Looks up Commons files by page id, `MAX_PER_REQUEST` per request. Files it
 * can't find (or a request that fails) are simply missing from the result;
 * `failed` counts the ids whose request failed, so the caller can report them.
 */
export async function commonsFiles(pageIds: readonly number[], http: Http): Promise<{ files: Map<number, CommonsFile>; failed: number }> {
  const files = new Map<number, CommonsFile>();
  let failed = 0;
  const unique = [...new Set(pageIds)];
  for (let i = 0; i < unique.length; i += MAX_PER_REQUEST) {
    const batch = unique.slice(i, i + MAX_PER_REQUEST);
    const result = await http.request(imageInfoUrl(batch));
    if (!result.ok) {
      failed += batch.length;
      continue;
    }
    let body: unknown;
    try {
      body = JSON.parse(result.body.toString("utf8"));
    } catch {
      failed += batch.length;
      continue;
    }
    for (const [id, file] of parseImageInfo(body)) files.set(id, file);
  }
  return { files, failed };
}
