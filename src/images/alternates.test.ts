// Spec for suggested alternate answers (#304): the image picker suggests other
// names a player might type, and the reviewer ticks the good ones. Only
// suggestions the game wouldn't already accept are shown; broad and very
// short ones are flagged; Wikidata is asked politely and its answers cached.
// Wikidata is mocked here (responses shaped like the real API's): no test
// reaches the network. Examples use practice-pack answers only.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { checkGuess } from "../game/guess.ts";
import {
  createSuggester,
  filterSuggestions,
  MAX_SUGGESTIONS,
  parseNames,
  parseSearch,
  parseSuggestionRequest,
  pluralForms,
  WIKIDATA_PAUSE_MS,
  type RawSuggestion,
} from "./alternates.ts";
import { USER_AGENT } from "./openverse.ts";
import type { WordNet, WordNetEntry } from "./wordnet.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const cacheFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "alternates-test-"));
  dirs.push(dir);
  return join(dir, "cache", "alternates.json");
};

const raw = (source: RawSuggestion["source"], ...texts: string[]) => texts.map((text) => ({ text, source }));
const texts = (list: { text: string }[]) => list.map((s) => s.text);

describe("pluralForms", () => {
  it("gives the plural or singular of the last word, keeping the rest", () => {
    expect(pluralForms("Strawberry")).toEqual(["Strawberries"]);
    expect(pluralForms("Strawberries")).toEqual(["Strawberry"]);
    expect(pluralForms("Golden Gate Bridge")).toEqual(["Golden Gate Bridges"]);
  });

  it("gives nothing for an answer that doesn't end in a word", () => {
    expect(pluralForms("Building 10")).toEqual([]);
  });
});

describe("filterSuggestions", () => {
  it("drops what the game already accepts, and keeps what it doesn't", () => {
    // "Giraffes" is one typo from "Giraffe"; "Strawberries" is three edits from "Strawberry".
    expect(filterSuggestions("Giraffe", [], raw("plural", "Giraffes"))).toEqual([]);
    const kept = filterSuggestions("Strawberry", [], raw("plural", "Strawberries"));
    expect(kept).toEqual([{ text: "Strawberries", sources: ["plural"], flags: [], listed: false }]);
    // The same rule the game plays by: what's shown isn't accepted yet.
    for (const s of kept) expect(checkGuess({ answer: "Strawberry", acceptedAnswers: [] }, s.text).kind).toBe("incorrect");
  });

  it("drops what an alternate already listed accepts", () => {
    // "GoldenGate" (a missing space) and "Goldne Gate" (one swap in a long word) both match "Golden Gate".
    const shown = filterSuggestions("Golden Gate Bridge", ["Golden Gate"], raw("wikidata", "GoldenGate", "Goldne Gate", "The Golden Gate"));
    expect(texts(shown)).toEqual(["The Golden Gate"]);
    // Without that alternate, the game accepts neither, so both would be shown.
    expect(texts(filterSuggestions("Golden Gate Bridge", [], raw("wikidata", "GoldenGate", "Goldne Gate")))).toEqual(["GoldenGate", "Goldne Gate"]);
  });

  it("shows an alternate that's already listed as ticked, so it can be unticked", () => {
    const shown = filterSuggestions("Giraffe", ["Giraffes"], raw("plural", "Giraffes"));
    expect(shown).toEqual([{ text: "Giraffes", sources: ["plural"], flags: [], listed: true }]);
  });

  it("shows the same suggestion once, with every source that gave it", () => {
    const shown = filterSuggestions("Strawberry", [], [...raw("plural", "Strawberries"), ...raw("wikidata", "strawberries", "Fragaria")]);
    expect(shown).toEqual([
      { text: "Strawberries", sources: ["plural", "wikidata"], flags: [], listed: false },
      { text: "Fragaria", sources: ["wikidata"], flags: [], listed: false },
    ]);
  });

  it("flags broader terms and very short ones for the reviewer, without hiding them", () => {
    const shown = filterSuggestions("Golden Gate Bridge", [], raw("wikidata", "Suspension Bridge", "GGB", "Golden Gate"), ["suspension bridge", "bridge"]);
    expect(shown.map((s) => [s.text, s.flags])).toEqual([
      ["Suspension Bridge", ["broad"]],
      ["GGB", ["short"]],
      ["Golden Gate", []],
    ]);
  });

  it("drops suggestions that can't be listed: empty, with a comma, or too long", () => {
    const shown = filterSuggestions("Giraffe", [], raw("wikidata", "  ", "!!!", "Giraffa camelopardalis, Linnaeus", "x".repeat(201), "camelopard"));
    expect(texts(shown)).toEqual(["camelopard"]);
  });

  it("tidies spaces, and shows at most as many as a review can list", () => {
    expect(texts(filterSuggestions("Giraffe", [], raw("wordnet", "  Giraffa   camelopardalis ")))).toEqual(["Giraffa camelopardalis"]);
    const many = Array.from({ length: 30 }, (_, i) => `Name number ${i}`);
    expect(filterSuggestions("Giraffe", [], raw("wikidata", ...many))).toHaveLength(MAX_SUGGESTIONS);
  });
});

describe("parseSearch and parseNames", () => {
  it("read the top item, and its English label and aliases", () => {
    const search = { search: [{ id: "Q44440", label: "Golden Gate Bridge", description: "suspension bridge on the San Francisco Bay" }, { id: "Q5579433" }] };
    expect(parseSearch(search)).toEqual({ id: "Q44440", label: "Golden Gate Bridge", description: "suspension bridge on the San Francisco Bay" });
    const entities = {
      entities: {
        Q44440: {
          labels: { en: { language: "en", value: "Golden Gate Bridge" } },
          aliases: { en: [{ language: "en", value: "Golden Gate" }, { language: "en", value: "The Golden Gate" }] },
        },
      },
    };
    expect(parseNames(entities, "Q44440")).toEqual(["Golden Gate Bridge", "Golden Gate", "The Golden Gate"]);
  });

  it("give nothing for an empty or malformed answer, never throwing", () => {
    for (const body of [null, {}, { search: [] }, { search: [{ id: "not-an-item" }] }, { search: "x" }]) expect(parseSearch(body)).toBeNull();
    for (const body of [null, {}, { entities: {} }, { entities: { Q1: { aliases: { en: "x" } } } }, { entities: { Q1: { aliases: { en: [null, { value: 3 }] } } } }]) {
      expect(parseNames(body, "Q1")).toEqual([]);
    }
  });
});

describe("parseSuggestionRequest", () => {
  it("takes an answer and the alternates already listed", () => {
    expect(parseSuggestionRequest({ answer: " Giraffe ", acceptedAnswers: ["Giraffes"] })).toEqual({ answer: "Giraffe", acceptedAnswers: ["Giraffes"] });
    expect(parseSuggestionRequest({ answer: "Giraffe" })).toEqual({ answer: "Giraffe", acceptedAnswers: [] });
  });

  it("refuses anything else, with a message for the page", () => {
    expect(() => parseSuggestionRequest(null)).toThrow(/answer/);
    expect(() => parseSuggestionRequest({ answer: "" })).toThrow(/answer/);
    expect(() => parseSuggestionRequest({ answer: "x".repeat(201) })).toThrow(/answer/);
    expect(() => parseSuggestionRequest({ answer: "Giraffe", acceptedAnswers: "Giraffes" })).toThrow(/acceptedAnswers/);
    expect(() => parseSuggestionRequest({ answer: "Giraffe", acceptedAnswers: Array(21).fill("x") })).toThrow(/acceptedAnswers/);
  });
});

// ---------------------------------------------------------------------------
// The suggester, with Wikidata mocked
// ---------------------------------------------------------------------------

/** Wikidata's answers for "Strawberry", shaped like the real API's. */
const STRAWBERRY = {
  search: { search: [{ id: "Q745", label: "Fragaria", description: "genus of plants" }] },
  entities: {
    entities: {
      Q745: { labels: { en: { value: "Fragaria" } }, aliases: { en: [{ value: "strawberry" }, { value: "strawberries" }] } },
    },
  },
};

type Call = { url: URL; headers: Record<string, string> };

function mockWikidata(answers: { search: unknown; entities: unknown }, status = 200) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, headers: init?.headers ?? {} });
    const body = parsed.searchParams.get("action") === "wbsearchentities" ? answers.search : answers.entities;
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch, calls };
}

function recordingSleep() {
  const waits: number[] = [];
  return { sleep: async (ms: number) => void waits.push(ms), waits };
}

/** A WordNet that knows "strawberry" (WordNet lists singular nouns). */
function fakeWordNet(entries: Record<string, WordNetEntry>) {
  const asked: string[] = [];
  const wordnet: WordNet = {
    lookup(word) {
      asked.push(word);
      return entries[word.toLowerCase()] ?? null;
    },
  };
  return { wordnet, asked };
}

const STRAWBERRY_WORDNET = { strawberry: { synonyms: [], broader: ["berry", "edible fruit", "fruit", "food"] } };

describe("createSuggester", () => {
  it("asks Wikidata politely: search, then the item's names, one at a time with a pause, with the project's User-Agent", async () => {
    const { fetch, calls } = mockWikidata(STRAWBERRY);
    const { sleep, waits } = recordingSleep();
    const suggest = createSuggester({ cacheFile: cacheFile(), fetch, sleep, wordnet: fakeWordNet(STRAWBERRY_WORDNET).wordnet });
    const result = await suggest("Strawberry", []);

    expect(calls.map((c) => c.url.searchParams.get("action"))).toEqual(["wbsearchentities", "wbgetentities"]);
    expect(calls[0]!.url.searchParams.get("search")).toBe("Strawberry");
    expect(calls[1]!.url.searchParams.get("ids")).toBe("Q745");
    expect(calls[1]!.url.searchParams.get("languages")).toBe("en");
    for (const c of calls) {
      expect(c.url.origin).toBe("https://www.wikidata.org");
      expect(c.headers["User-Agent"]).toBe(USER_AGENT);
    }
    expect(USER_AGENT).toMatch(/github\.com\/cs193v-final\/final-project/u); // names the tool and the repo (Wikimedia's policy)
    expect(waits).toEqual([WIKIDATA_PAUSE_MS]);

    expect(result.wikidataItem).toEqual({ id: "Q745", label: "Fragaria", description: "genus of plants" });
    expect(result.suggestions).toEqual([
      { text: "Strawberries", sources: ["plural", "wikidata"], flags: [], listed: false },
      { text: "Fragaria", sources: ["wikidata"], flags: [], listed: false },
    ]);
    expect(result.notes).toEqual([]);
  });

  it("adds WordNet's synonyms and flags its broader terms, from whichever source they come", async () => {
    const { fetch } = mockWikidata({ search: { search: [] }, entities: {} });
    const { wordnet } = fakeWordNet({ giraffe: { synonyms: ["camelopard", "Giraffa camelopardalis"], broader: ["ruminant", "mammal"] } });
    const suggest = createSuggester({ cacheFile: cacheFile(), fetch, sleep: recordingSleep().sleep, wordnet });
    const result = await suggest("Giraffe", []);
    expect(result.suggestions.map((s) => [s.text, s.sources, s.flags])).toEqual([
      ["camelopard", ["wordnet"], []],
      ["Giraffa camelopardalis", ["wordnet"], []],
    ]);
    expect(result.wikidataItem).toBeNull();
    expect(filterSuggestions("Giraffe", [], raw("wikidata", "Mammal"), ["mammal"])[0]!.flags).toEqual(["broad"]);
  });

  it("looks a plural answer up in WordNet as its singular", async () => {
    const { fetch } = mockWikidata({ search: { search: [] }, entities: {} });
    const { wordnet, asked } = fakeWordNet(STRAWBERRY_WORDNET);
    const suggest = createSuggester({ cacheFile: cacheFile(), fetch, sleep: recordingSleep().sleep, wordnet });
    await suggest("Strawberries", []);
    expect(asked).toEqual(["Strawberries", "Strawberry"]);
  });

  it("caches Wikidata's answers in the cache file, so each answer is looked up once", async () => {
    const file = cacheFile();
    const first = mockWikidata(STRAWBERRY);
    await createSuggester({ cacheFile: file, fetch: first.fetch, sleep: recordingSleep().sleep, wordnet: null })("Strawberry", []);
    expect(first.calls).toHaveLength(2);
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).wikidata.strawberry.item.id).toBe("Q745");

    // A later run of the review page, and a different spelling of the same answer.
    const again = mockWikidata(STRAWBERRY);
    const result = await createSuggester({ cacheFile: file, fetch: again.fetch, sleep: recordingSleep().sleep, wordnet: null })("strawberry ", []);
    expect(again.calls).toHaveLength(0);
    expect(texts(result.suggestions)).toContain("Fragaria");
  });

  it("caches \"nothing found\" too, without asking for names", async () => {
    const file = cacheFile();
    const first = mockWikidata({ search: { search: [] }, entities: {} });
    const suggest = createSuggester({ cacheFile: file, fetch: first.fetch, sleep: recordingSleep().sleep, wordnet: null });
    await suggest("Golden Gate Bridge", []);
    await suggest("Golden Gate Bridge", []);
    expect(first.calls.map((c) => c.url.searchParams.get("action"))).toEqual(["wbsearchentities"]);
  });

  it("shares one lookup between cards asking for the same answer at once", async () => {
    const { fetch, calls } = mockWikidata(STRAWBERRY);
    const suggest = createSuggester({ cacheFile: cacheFile(), fetch, sleep: recordingSleep().sleep, wordnet: null });
    const [a, b] = await Promise.all([suggest("Strawberry", []), suggest("Strawberry", ["Strawberries"])]);
    expect(calls).toHaveLength(2);
    expect(a.suggestions.find((s) => s.text === "Strawberries")?.listed).toBe(false);
    expect(b.suggestions.find((s) => s.text === "Strawberries")?.listed).toBe(true);
  });

  it("still suggests from the other sources when Wikidata fails, says so, and tries again next time", async () => {
    const file = cacheFile();
    const down = mockWikidata(STRAWBERRY, 500);
    const suggest = createSuggester({ cacheFile: file, fetch: down.fetch, sleep: recordingSleep().sleep, wordnet: fakeWordNet(STRAWBERRY_WORDNET).wordnet });
    const result = await suggest("Strawberry", []);
    expect(texts(result.suggestions)).toEqual(["Strawberries"]);
    expect(result.notes).toEqual([expect.stringMatching(/Wikidata didn't answer \(HTTP 500\)/u)]);
    expect(existsSync(file)).toBe(false);
    await suggest("Strawberry", []);
    expect(down.calls).toHaveLength(2); // asked again: a failure isn't cached
  });

  it("says when WordNet isn't installed, and how to install it", async () => {
    const { fetch } = mockWikidata(STRAWBERRY);
    const result = await createSuggester({ cacheFile: cacheFile(), fetch, sleep: recordingSleep().sleep, wordnet: null })("Strawberry", []);
    expect(result.notes).toEqual([expect.stringContaining("npm run wordnet:install")]);
    expect(texts(result.suggestions)).toEqual(["Strawberries", "Fragaria"]);
  });

  it("still suggests when WordNet's files can't be read, and says so", async () => {
    const { fetch } = mockWikidata(STRAWBERRY);
    const broken: WordNet = {
      lookup() {
        throw new Error('WordNet: bad synset line "x"');
      },
    };
    const result = await createSuggester({ cacheFile: cacheFile(), fetch, sleep: recordingSleep().sleep, wordnet: broken })("Strawberry", []);
    expect(texts(result.suggestions)).toEqual(["Strawberries", "Fragaria"]);
    expect(result.notes).toEqual([expect.stringMatching(/WordNet couldn't be read/u)]);
  });

  it("treats any answer as a plain cache key, and skips cache entries that aren't lookups", async () => {
    const file = cacheFile();
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ wikidata: { strawberry: { item: "Q745", names: "Fragaria" } } }));
    const { fetch, calls } = mockWikidata({ search: { search: [] }, entities: {} });
    const suggest = createSuggester({ cacheFile: file, fetch, sleep: recordingSleep().sleep, wordnet: null });
    for (const answer of ["Constructor", "__proto__", "toString", "Strawberry"]) {
      expect((await suggest(answer, [])).notes, answer).toEqual([expect.stringContaining("WordNet isn't installed")]);
    }
    expect(calls).toHaveLength(4); // each one looked up, none read from Object.prototype or the bad entry
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).wikidata).sort()).toEqual(["__proto__", "constructor", "strawberry", "tostring"]);
  });

  it("starts again from an unreadable cache file instead of failing", async () => {
    const file = cacheFile();
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{ not json");
    const { fetch, calls } = mockWikidata(STRAWBERRY);
    const result = await createSuggester({ cacheFile: file, fetch, sleep: recordingSleep().sleep, wordnet: null })("Strawberry", []);
    expect(calls).toHaveLength(2);
    expect(texts(result.suggestions)).toContain("Fragaria");
    expect(JSON.parse(readFileSync(file, "utf8")).wikidata.strawberry.names).toContain("Fragaria");
  });
});
