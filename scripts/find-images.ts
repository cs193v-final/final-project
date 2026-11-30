// Image picker, step 1 (#179): find openly licensed photo candidates for a
// theme, for a person to review (#180).
//
//   npm run images:find -- --theme <theme> --answers "<answer>,<answer>,…"
//   npm run images:find -- --theme <theme> --answers "<answer>" --per-answer 8 --pages 8
//   npm run images:find -- --theme <theme> --answers "<answer>" --source nasa
//
// For each answer it searches Openverse (Wikimedia Commons photos; the
// default) or, with --source nasa, NASA's image library (#327), and saves up
// to --per-answer photos (default 6) to content/candidates/<theme>/: a
// ~1,280 px preview of each, named with a random pz- id, plus their details
// and credits in candidates.json there. Run it again to add more: photos
// already saved are skipped. --out puts them somewhere else, which must be
// outside the repo or git-ignored: nothing it downloads is ever committed
// (the repo is public).
//
// Full-size originals aren't downloaded here (#327): the review page fetches
// one when you open it at full size or approve it, export fetches any still
// missing, and `npm run images:fetch-approved -- --theme <theme>` fetches all
// of a theme's approved ones.
//
// Filters (src/images/openverse.ts, src/images/nasa.ts): CC0, Public Domain
// Mark, CC BY and CC BY-SA only (no NC or ND: cropping is a change), or NASA
// photos with no other copyright holder; the original at least --min-width px
// wide (default 3000), checked on its real size before anything is
// downloaded; JPEG files only; not marked mature or sensitive, and no logos
// or insignia; BY and BY-SA need a named creator. Credits of BY and BY-SA
// photos, and NASA's, say "cropped".
//
// Requests (src/images/http.ts): the project's User-Agent (Wikimedia's
// policy); one request at a time to each API with a pause between them
// (--pause-ms, default 1500); at most two image downloads at once; and on
// HTTP 429 or 503, a wait for the server's Retry-After (up to 15 minutes, with
// the whole host paused), then a few retries. Anything still refused is
// reported at the end: run the same command again later to fetch it.
// Anonymous Openverse use allows about 100 requests a minute and 1,000 a day;
// NASA's library needs no key. No token is used. If we ever add one, it goes
// only in .env.local, and a person records it in SECRETS.md and
// COST-CONTROLS.md.
//
// Never write real daily or Stanford answers in issues or PRs.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { createHttp, realSleep, type Fetch } from "../src/images/http.ts";
import { DEFAULT_MIN_WIDTH, findCandidates, PHOTO_SOURCES, themeSlug, type PhotoSource } from "../src/images/openverse.ts";
import { assertNotCommittable, REPO_ROOT } from "./not-committable.ts";

const USAGE = 'Usage: npm run images:find -- --theme <theme> --answers "<answer>,<answer>" [--source openverse|nasa] [--per-answer 6] [--pages 5] [--min-width 3000] [--out <folder>]';

function positiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a whole number of at least 1`);
  return n;
}

export async function main(argv: string[], fetchFn: Fetch = fetch): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      theme: { type: "string" },
      answers: { type: "string" },
      "per-answer": { type: "string" },
      pages: { type: "string" },
      "min-width": { type: "string" },
      "pause-ms": { type: "string" },
      source: { type: "string" },
      out: { type: "string" },
    },
  });
  if (values.theme === undefined || values.answers === undefined) {
    console.error(USAGE);
    return 2;
  }
  const source = (values.source ?? "openverse") as PhotoSource;
  if (!PHOTO_SOURCES.includes(source)) throw new Error(`--source must be ${PHOTO_SOURCES.join(" or ")}`);
  const answers = values.answers.split(",").map((a) => a.trim()).filter((a) => a !== "");
  if (answers.length === 0) throw new Error("--answers needs at least one answer");
  const outDir =
    values.out === undefined
      ? join(REPO_ROOT, "content", "candidates", themeSlug(values.theme))
      : isAbsolute(values.out)
        ? values.out
        : resolve(values.out);
  assertNotCommittable(outDir);

  const log = (line: string) => console.log(line);
  const http = createHttp({ fetch: fetchFn, sleep: realSleep, log, pauseMs: positiveInt(values["pause-ms"], 1500, "pause-ms") });
  const { saved, skipped, failed, stopped } = await findCandidates({
    answers,
    outDir,
    source,
    perAnswer: positiveInt(values["per-answer"], 6, "per-answer"),
    maxPages: positiveInt(values.pages, 5, "pages"),
    minWidth: positiveInt(values["min-width"], DEFAULT_MIN_WIDTH, "min-width"),
    http,
    log,
  });
  console.log(`Saved ${saved.length} photo(s) to ${outDir} (${skipped} result(s) skipped by the filters).`);
  if (failed > 0) console.log(`${failed} photo(s) couldn't be fetched (rate limits or network): run the same command again to try them.`);
  for (const { lane, until } of stopped) {
    console.log(`${lane} asked us to wait until ${new Date(until).toTimeString().slice(0, 5)}: run the same command again after that.`);
  }
  console.log("Next: review them (#180). Only previews were downloaded; full-size photos come when you need them. Nothing in that folder is ever committed.");
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
