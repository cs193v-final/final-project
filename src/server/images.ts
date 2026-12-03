// Serves per-level puzzle images (#57). Server-only.
//
// GET /img/<id>.webp → the stored bytes. The id is 128 random bits; the server
// sends a level's URL only once the player has reached it (PublicRound.imageSrc),
// so knowing one URL never gives you another. Because an id always means the
// same bytes (re-cutting makes new ids), responses are cached for a year by
// browsers and the CDN, so most loads never reach this code.
import "server-only";

import { getImageFile, type AnyDb } from "@/db/images";

const FILE_NAME = /^([0-9a-f]{32})\.webp$/;

/**
 * Whether `url` is exactly `/img/<file>`, as the server hands it out: no query
 * string (checked on the string, since `URL.search` is "" for a bare `?`) and no
 * percent-encoding (`URL.pathname` keeps it as sent).
 */
function isExactImageUrl(url: string, file: string): boolean {
  if (url.includes("?")) return false;
  return new URL(url).pathname === `/img/${file}`;
}

/** A year, the longest cache lifetime browsers honour. */
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

function notFound(): Response {
  // Not cached: an image that's missing now may be cut later under the same name.
  return new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * The response for `GET /img/<file>`. Anything but `<32 hex>.webp`, spelled
 * exactly that way, is a 404 before `connect` is even called, so junk requests
 * never open a database client.
 *
 * `url` is the request's URL (`request.url`). Image URLs are only ever handed
 * out in one spelling. A CDN that caches other spellings separately would let
 * each one skip the cache and read the image from the database, so, without a
 * database read, these are a 404:
 * - any query string: `?n=1`, `?n=2`, … (security audit M5, #95);
 * - percent-encoding in the path, such as `/img/%37….webp` or `/img/…%2ewebp`.
 *   Next decodes those into the same `file`, but `request.url` keeps them as
 *   sent (final security audit N2, #347).
 *
 * Next itself drops a bare trailing `?` and resolves `..` segments before the
 * route runs, so those can't be told apart here. Vercel's CDN caches a bare `?`
 * with the plain URL and doesn't route `..` at all (checked on production, Dec 3).
 */
export async function imageResponse(connect: () => AnyDb, file: string, url: string): Promise<Response> {
  if (!isExactImageUrl(url, file)) return notFound();
  const id = FILE_NAME.exec(file)?.[1];
  if (id === undefined) return notFound();
  const image = await getImageFile(connect(), id);
  if (image === null) return notFound();
  return new Response(new Uint8Array(image.bytes), {
    status: 200,
    headers: {
      "Content-Type": image.contentType,
      "Content-Length": String(image.bytes.byteLength),
      "Cache-Control": `public, max-age=${ONE_YEAR_SECONDS}, immutable`,
      // For Vercel's CDN, which caches on this header (or s-maxage), not on
      // max-age alone (security audit M6, #95).
      "CDN-Cache-Control": `max-age=${ONE_YEAR_SECONDS}`,
      // Only ever an image: browsers mustn't guess another type, and other
      // sites can't embed it. next.config.ts also sends nosniff on every
      // response (#105); this one keeps the route safe on its own.
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      // Puzzle images shouldn't turn up in image search.
      "X-Robots-Tag": "noindex",
    },
  });
}
