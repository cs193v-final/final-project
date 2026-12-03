// Image picker (#304): suggest other answers a player might type for a photo,
// for the reviewer to tick on the review page (#180). Ticked ones join the
// review's `acceptedAnswers`, which the export writes to the content file.
// Scripts only: app code never imports this.
//
// Sources:
// - Wikidata: the top item for the answer, its English label and aliases
//   ("Golden Gate" for "Golden Gate Bridge", "Fragaria" for "Strawberry").
// - WordNet (local, ./wordnet.ts): the other words of the answer's most common
//   sense ("camelopard" for "Giraffe").
// - Plural and singular forms of the last word ("Strawberries").
//
// Then, before anything is shown:
// - dropped: anything the game already accepts, judged by the game's own
//   `checkGuess` against the answer and the alternates already listed, so
//   "Giraffes" (one typo from "Giraffe") goes and "Strawberries" (three) stays;
//   and anything that can't be listed (a comma: "Also accept" is
//   comma-separated) or is longer than a review allows.
// - flagged for the reviewer: broader terms (a WordNet hypernym of the
//   answer, like "mammal"), which would make the puzzle too easy or wrong,
//   and very short ones.
// - merged: the same suggestion from several sources is shown once.
//
// Wikidata is asked one request at a time, with a pause between requests, a
// back-off on HTTP 429/503 and the project's User-Agent (Wikimedia's policy).
// Its answers are cached in content/cache/alternates.json (git-ignored), so
// each answer is looked up once. The lookups send answer words to Wikidata:
// fine, since no user data is involved.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import pluralize from "pluralize";

import { checkGuess, normalizeGuess } from "../game/guess.ts";
import { fetchWithBackoff, type Fetch, type Sleep } from "./openverse.ts";
import type { WordNet } from "./wordnet.ts";

export const WIKIDATA_API = "https://www.wikidata.org/w/api.php";

/** Wikimedia asks for requests one at a time; a second apart is well within that. */
export const WIKIDATA_PAUSE_MS = 1000;

/** A review lists up to 20 alternates (src/images/review.ts), each up to 200 characters. */
export const MAX_SUGGESTIONS = 20;
const MAX_LENGTH = 200;

/** Suggestions this short (letters and digits only) are flagged: "GGB" would be a lucky guess. */
const SHORT = 3;

export type SuggestionSource = "wikidata" | "wordnet" | "plural";
export type SuggestionFlag = "broad" | "short";

export type RawSuggestion = { text: string; source: SuggestionSource };

export type Suggestion = {
  text: string;
  sources: SuggestionSource[];
  flags: SuggestionFlag[];
  listed: boolean; // already in the review's acceptedAnswers, so the page shows it ticked
};

export type SuggestionResult = {
  suggestions: Suggestion[];
  wikidataItem: WikidataItem | null; // which item the Wikidata names came from, for the reviewer to check
  notes: string[]; // a source that didn't answer, and why
};

export type WikidataItem = { id: string; label: string; description: string };
export type WikidataNames = { item: WikidataItem | null; names: string[] };

/** Plural and singular forms of the answer's last word: "Golden Gate Bridges". */
export function pluralForms(answer: string): string[] {
  const match = /^(.*?)(\p{L}+)$/u.exec(answer.trim());
  const head = match?.[1] ?? "";
  const last = match?.[2];
  if (last === undefined) return []; // ends in a digit or a symbol: "Building 10"
  return [...new Set([pluralize.plural(last), pluralize.singular(last)])].filter((w) => w !== last).map((w) => head + w);
}

const letters = (text: string) => normalizeGuess(text).replace(/ /gu, "");

/**
 * Turns raw suggestions into what the page shows: drops the ones the game
 * already accepts and the ones that can't be listed, merges repeats, and flags
 * broad and short ones. `broader` is the answer's broader terms (WordNet).
 */
export function filterSuggestions(
  answer: string,
  acceptedAnswers: readonly string[],
  raw: readonly RawSuggestion[],
  broader: readonly string[] = [],
): Suggestion[] {
  const listed = new Set(acceptedAnswers.map(normalizeGuess));
  const broad = new Set(broader.map(normalizeGuess));
  const byKey = new Map<string, Suggestion>();
  for (const { text: rawText, source } of raw) {
    const text = rawText.trim().replace(/\s+/gu, " ");
    const key = normalizeGuess(text);
    if (key === "" || text.includes(",") || text.length > MAX_LENGTH) continue;
    const known = byKey.get(key);
    if (known) {
      if (!known.sources.includes(source)) known.sources.push(source);
      continue;
    }
    const isListed = listed.has(key);
    // Already accepted through the answer or another alternate: ticking it would change nothing.
    if (!isListed && checkGuess({ answer, acceptedAnswers: [...acceptedAnswers] }, text).kind === "correct") continue;
    const flags: SuggestionFlag[] = [];
    if (broad.has(key)) flags.push("broad");
    if (letters(text).length <= SHORT) flags.push("short");
    byKey.set(key, { text, sources: [source], flags, listed: isListed });
  }
  return [...byKey.values()].slice(0, MAX_SUGGESTIONS);
}

// ---------------------------------------------------------------------------
// Wikidata
// ---------------------------------------------------------------------------

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

export type SuggestionRequest = { answer: string; acceptedAnswers: string[] };

/** Checks what the review page asks for; throws a message for the page to show. */
export function parseSuggestionRequest(value: unknown): SuggestionRequest {
  const data = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const ok = (v: unknown): v is string => isText(v) && v.length <= MAX_LENGTH;
  if (!ok(data.answer)) throw new Error(`answer must be text of 1 to ${MAX_LENGTH} characters`);
  const accepted = data.acceptedAnswers ?? [];
  if (!Array.isArray(accepted) || accepted.length > MAX_SUGGESTIONS || !accepted.every(ok)) {
    throw new Error(`acceptedAnswers must be a list of up to ${MAX_SUGGESTIONS}`);
  }
  return { answer: data.answer.trim(), acceptedAnswers: accepted.map((a) => a.trim()) };
}

/** A request to Wikidata gives up after this long, so the page never waits forever. */
export const REQUEST_TIMEOUT_MS = 15_000;
export const fetchWithTimeout: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

function wikidataUrl(params: Record<string, string>): string {
  return `${WIKIDATA_API}?${new URLSearchParams({ ...params, format: "json", formatversion: "2" })}`;
}

/** The top item from `wbsearchentities`, or null if there's none. */
export function parseSearch(body: unknown): WikidataItem | null {
  const top = (body as { search?: unknown })?.search;
  const first: unknown = Array.isArray(top) ? top[0] : undefined;
  if (typeof first !== "object" || first === null) return null;
  const { id, label, description } = first as Record<string, unknown>;
  if (!isText(id) || !/^Q\d+$/u.test(id)) return null;
  return { id, label: isText(label) ? label : "", description: isText(description) ? description : "" };
}

/** The item's English label and aliases from `wbgetentities`. */
export function parseNames(body: unknown, id: string): string[] {
  type Value = { value?: unknown } | undefined;
  const entity = (body as { entities?: Record<string, unknown> })?.entities?.[id] as
    | { labels?: { en?: Value }; aliases?: { en?: unknown } }
    | undefined;
  const aliases = entity?.aliases?.en;
  const values: unknown[] = [entity?.labels?.en?.value, ...(Array.isArray(aliases) ? aliases.map((a: Value) => a?.value) : [])];
  return values.filter(isText);
}

/** A cached lookup as read back from disk, or null if it isn't one (an edited or older file). */
function cachedNames(value: unknown): WikidataNames | null {
  if (typeof value !== "object" || value === null) return null;
  const { item, names } = value as Record<string, unknown>;
  if (!Array.isArray(names) || !names.every(isText)) return null;
  if (item === null) return { item: null, names };
  const i = item as Record<string, unknown> | undefined;
  if (typeof i !== "object" || !isText(i.id) || typeof i.label !== "string" || typeof i.description !== "string") return null;
  return { item: { id: i.id, label: i.label, description: i.description }, names };
}

/** The cache file as a Map by normalized answer (a Map, so an answer like "constructor" is just a key). */
function readCache(file: string): Map<string, WikidataNames> {
  const cache = new Map<string, WikidataNames>();
  try {
    const data = (JSON.parse(readFileSync(file, "utf8")) as { wikidata?: unknown }).wikidata;
    for (const [key, value] of Object.entries(typeof data === "object" && data !== null ? data : {})) {
      const names = cachedNames(value);
      if (names) cache.set(key, names);
    }
  } catch {
    // missing or unreadable: start again
  }
  return cache;
}

function writeCache(file: string, cache: Map<string, WikidataNames>) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ wikidata: Object.fromEntries(cache) }, null, 2)}\n`);
  renameSync(`${file}.tmp`, file); // never half-written
}

export type SuggesterOptions = {
  cacheFile: string; // in the git-ignored content/ folder, already checked by the caller
  fetch: Fetch;
  sleep: Sleep;
  wordnet: WordNet | null; // null: not installed, and the result says so
  pauseMs?: number;
};

/**
 * Returns `suggest(answer, acceptedAnswers)`. Wikidata lookups are cached on
 * disk, shared between calls for the same answer while one is under way, and
 * sent one at a time with a pause between requests.
 */
export function createSuggester({ cacheFile, fetch, sleep, wordnet, pauseMs = WIKIDATA_PAUSE_MS }: SuggesterOptions) {
  const cache = existsSync(cacheFile) ? readCache(cacheFile) : new Map<string, WikidataNames>();
  const pending = new Map<string, Promise<WikidataNames>>();
  let queue: Promise<unknown> = Promise.resolve();
  let first = true;

  /** One request at a time, a pause between them. */
  const get = (url: string): Promise<unknown> => {
    const run = queue.then(async () => {
      if (!first) await sleep(pauseMs);
      first = false;
      const response = await fetchWithBackoff(url, fetch, sleep);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json() as Promise<unknown>;
    });
    queue = run.catch(() => undefined);
    return run;
  };

  const lookUp = async (answer: string): Promise<WikidataNames> => {
    const item = parseSearch(await get(wikidataUrl({ action: "wbsearchentities", search: answer, language: "en", uselang: "en", type: "item", limit: "1" })));
    if (item === null) return { item: null, names: [] };
    const names = parseNames(await get(wikidataUrl({ action: "wbgetentities", ids: item.id, props: "labels|aliases", languages: "en" })), item.id);
    return { item, names };
  };

  const wikidata = (answer: string): Promise<WikidataNames> => {
    const key = normalizeGuess(answer);
    const cached = cache.get(key);
    if (cached) return Promise.resolve(cached);
    let lookup = pending.get(key);
    if (lookup === undefined) {
      lookup = lookUp(answer).then((found) => {
        cache.set(key, found); // only answers are cached; a failed lookup is tried again next time
        writeCache(cacheFile, cache);
        return found;
      });
      pending.set(key, lookup);
      void lookup.then(
        () => pending.delete(key),
        () => pending.delete(key),
      );
    }
    return lookup;
  };

  return async function suggest(answer: string, acceptedAnswers: readonly string[]): Promise<SuggestionResult> {
    const notes: string[] = [];
    const raw: RawSuggestion[] = pluralForms(answer).map((text) => ({ text, source: "plural" }));

    let wikidataItem: WikidataItem | null = null;
    try {
      const found = await wikidata(answer);
      wikidataItem = found.item;
      raw.push(...found.names.map((text) => ({ text, source: "wikidata" as const })));
    } catch (error) {
      notes.push(`Wikidata didn't answer (${error instanceof Error ? error.message : String(error)}); reload to try again.`);
    }

    let broader: string[] = [];
    if (wordnet === null) {
      notes.push("WordNet isn't installed, so there are no synonyms and broad terms aren't flagged: npm run wordnet:install");
    } else {
      try {
        // WordNet lists singular nouns: "Strawberries" is found as "strawberry".
        const entry = wordnet.lookup(answer) ?? pluralForms(answer).map((form) => wordnet.lookup(form)).find((e) => e !== null) ?? null;
        if (entry) {
          raw.push(...entry.synonyms.map((text) => ({ text, source: "wordnet" as const })));
          broader = entry.broader;
        }
      } catch (error) {
        notes.push(`WordNet couldn't be read (${error instanceof Error ? error.message : String(error)}): npm run wordnet:install`);
      }
    }

    return { suggestions: filterSuggestions(answer, acceptedAnswers, raw, broader), wikidataItem, notes };
  };
}

export type Suggest = ReturnType<typeof createSuggester>;
