// Image picker (#327): download the full-size originals of a theme's approved
// photos, which `npm run images:find` leaves as previews.
//
//   npm run images:fetch-approved -- --theme <theme>
//
// The review page already fetches an original when you approve a photo, and
// export fetches any still missing, so this is for catching up in one go
// (say, after approving with the server stopped, or before exporting a big
// pack). Originals already downloaded, or saved for another theme, aren't
// downloaded again. Requests go through src/images/http.ts: the project's
// User-Agent, at most two at once, and a polite wait on HTTP 429.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createHttp, realSleep, type Fetch } from "../src/images/http.ts";
import { themeSlug } from "../src/images/openverse.ts";
import { createOriginals, fetchApprovedOriginals } from "../src/images/originals.ts";
import { assertNotCommittable, REPO_ROOT } from "./not-committable.ts";

const USAGE = "Usage: npm run images:fetch-approved -- --theme <theme>";

export async function main(argv: string[], fetchFn: Fetch = fetch, contentDir = join(REPO_ROOT, "content")): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { theme: { type: "string" } } });
  if (values.theme === undefined) {
    console.error(USAGE);
    return 2;
  }
  const themeDir = join(contentDir, "candidates", themeSlug(values.theme));
  if (!existsSync(themeDir)) {
    console.error(`No candidates for "${values.theme}" (looked in ${themeDir}).`);
    return 1;
  }
  assertNotCommittable(themeDir);
  const log = (line: string) => console.log(line);
  const originals = createOriginals(createHttp({ fetch: fetchFn, sleep: realSleep, log }));
  const { downloaded, copied, here, failed } = await fetchApprovedOriginals(themeDir, originals, log);
  console.log(`Full-size photos: ${downloaded} downloaded, ${copied} copied from another theme, ${here} already here.`);
  if (failed.length > 0) {
    console.log(`${failed.length} couldn't be fetched: run the same command again later.`);
    return 1;
  }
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
