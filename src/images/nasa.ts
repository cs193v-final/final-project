// NASA as a second photo source for the image picker (#327): the NASA Image
// and Video Library (images-api.nasa.gov), which needs no key. Scripts only.
//
// Search results already say how big each original is (the `~orig` link) and
// link a 1,280 px preview (`~medium`), so the 3,000 px check and the preview
// need no extra requests. The copyright check reads the photo's
// `metadata.json` (one request to NASA's image host, only for photos that
// passed the other filters).
//
// Kept: images only, JPEG originals at least `minWidth` wide, not mainly a
// logo or insignia, and no copyright holder named other than NASA. Credits
// say "NASA" plus the photographer or the center, and "cropped".
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import type { Credit } from "./openverse.ts";

export const NASA_API = "https://images-api.nasa.gov/search";

/** NASA's center codes in its metadata, for credits like "NASA Johnson Space Center". */
export const NASA_CENTERS: Record<string, string> = {
  AFRC: "Armstrong Flight Research Center",
  ARC: "Ames Research Center",
  GRC: "Glenn Research Center",
  GSFC: "Goddard Space Flight Center",
  HQ: "Headquarters",
  JPL: "Jet Propulsion Laboratory",
  JSC: "Johnson Space Center",
  KSC: "Kennedy Space Center",
  LARC: "Langley Research Center",
  MSFC: "Marshall Space Flight Center",
  SSC: "Stennis Space Center",
};

export const NASA_LICENSE = "Public domain (NASA), cropped";

export function nasaSearchUrl(answer: string, page: number, pageSize = 50): string {
  const params = new URLSearchParams({ q: answer, media_type: "image", page: String(page), page_size: String(pageSize) });
  return `${NASA_API}?${params}`;
}

/** The fields we read from one search result. Anything may be missing. */
export type NasaItem = {
  href?: unknown;
  data?: { nasa_id?: unknown; title?: unknown; media_type?: unknown; center?: unknown; photographer?: unknown; secondary_creator?: unknown; keywords?: unknown; description?: unknown }[];
  links?: { href?: unknown; rel?: unknown; width?: unknown; height?: unknown }[];
};

/** A result that passed the filters a search result can tell us. */
export type NasaPhoto = {
  nasaId: string;
  title: string;
  originalUrl: string;
  width: number;
  height: number;
  previewUrl: string;
  metadataUrl: string;
  credit: Credit;
};

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Mainly a logo, insignia or mission patch: not a photo to guess. */
const LOGO = /\b(logos?|insignias?|emblems?|patch(es)?|badges?|meatball|decals?)\b/iu;

/** "NASA/Jane Doe", or "NASA Johnson Space Center", or just "NASA". */
export function nasaCredit(data: NonNullable<NasaItem["data"]>[number], nasaId: string): Credit {
  const named = [data.photographer, data.secondary_creator].find(isText)?.trim();
  const center = isText(data.center) ? NASA_CENTERS[data.center.trim().toUpperCase()] : undefined;
  const source = named !== undefined ? (/^nasa\b/iu.test(named) ? named : `NASA/${named}`) : center !== undefined ? `NASA ${center}` : "NASA";
  return { source, license: NASA_LICENSE, url: `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}` };
}

/** Checks a search result. Returns the photo, or why it's skipped. */
export function parseNasaItem(item: NasaItem, minWidth: number): { photo: NasaPhoto } | { skip: string } {
  const data = Array.isArray(item.data) ? item.data[0] : undefined;
  if (data === undefined || !isText(data.nasa_id)) return { skip: "no NASA id" };
  if (data.media_type !== "image") return { skip: "not an image" };
  const keywords = Array.isArray(data.keywords) ? data.keywords.filter(isText) : [];
  const title = isText(data.title) ? data.title.trim() : "";
  if (LOGO.test(title) || keywords.some((k) => LOGO.test(k))) return { skip: "a logo or insignia" };
  const links = Array.isArray(item.links) ? item.links : [];
  const original = links.find((l) => l.rel === "canonical" && isText(l.href));
  if (original === undefined || !isNum(original.width) || !isNum(original.height)) return { skip: "no original size" };
  const originalUrl = original.href as string;
  if (!/\.jpe?g$/iu.test(new URL(originalUrl).pathname)) return { skip: "the original isn't a JPEG" };
  if (original.width < minWidth) return { skip: `under ${minWidth} px wide` };
  const previews = links.filter((l) => l.rel === "alternate" && isText(l.href) && isNum(l.width) && l.width >= 1000);
  const preview = previews.sort((a, b) => (a.width as number) - (b.width as number))[0];
  if (preview === undefined) return { skip: "no preview" };
  return {
    photo: {
      nasaId: data.nasa_id.trim(),
      title,
      originalUrl,
      width: original.width,
      height: original.height,
      previewUrl: preview.href as string,
      metadataUrl: originalUrl.replace(/[^/]+$/u, "metadata.json"),
      credit: nasaCredit(data, data.nasa_id.trim()),
    },
  };
}

/** The metadata fields that name a copyright holder. (Not the colour profile's "ProfileCopyright".) */
const COPYRIGHT_FIELDS = ["EXIF:Copyright", "IPTC:CopyrightNotice", "XMP:Rights", "XMP:Copyright", "Photoshop:CopyrightNotice"];

/** Words that mean someone besides NASA (an agency, a company, a university) holds rights too. */
const OTHER_HOLDER = /\b(esa|jaxa|csa|roscosmos|eso|caltech|university|institute|observatory|inc|corp|corporation|llc|ltd|gmbh|getty|reuters|ap|afp|associated press)\b/iu;

/**
 * Whether one copyright value names only NASA. Accepted: nothing, "Public
 * domain", "NASA", "NASA/Jane Doe" (NASA's way of crediting its
 * photographers), "NASA Goddard". Anything else, including "NASA/ESA" or
 * "© Jane Doe", names another holder.
 */
export function onlyNasa(value: string): boolean {
  const v = value
    .replace(/©|\(c\)|copyright|all rights reserved/giu, " ")
    .replace(/\b(19|20)\d\d\b/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^[\s.,:;-]+|[\s.,:;-]+$/gu, "");
  if (v === "" || /^public domain\b/iu.test(v)) return true;
  if (!/^nasa\b/iu.test(v)) return false;
  const rest = v.replace(/^nasa\b/iu, "");
  return !OTHER_HOLDER.test(rest) && !/,|&|\band\b|\//iu.test(rest.replace(/^\s*\//u, ""));
}

/**
 * Why a photo's `metadata.json` rules it out (a copyright holder other than
 * NASA), or `null` if it's fine.
 */
export function copyrightProblem(metadata: Record<string, unknown>): string | null {
  for (const field of COPYRIGHT_FIELDS) {
    const raw = metadata[field];
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
      if (isText(value) && !onlyNasa(value)) return `copyright: "${value.trim().slice(0, 60)}"`;
    }
  }
  return null;
}
