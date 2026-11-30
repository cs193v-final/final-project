// A small reader for WordNet's noun files (#304), for the image picker's
// alternate-answer suggestions: a word's other names ("camelopard" for
// "giraffe") and the broader terms above it ("ruminant", "mammal"), which a
// reviewer shouldn't accept because they'd make the puzzle too easy.
// Scripts only: app code never imports this.
//
// WordNet is local, so a lookup sends nothing over the network. Its files come
// from `wordnet-db`, installed separately into tools/wordnet/ (about 35 MB) so
// the app's install stays small: npm run wordnet:install.
//
// The files (https://wordnet.princeton.edu/documentation/wndb5wn):
// - index.noun: one line per word, `lemma pos synset_cnt p_cnt [ptr…]
//   sense_cnt tagsense_cnt offset…`, with senses from most to least common.
// - data.noun: one synset per line, found by its byte offset: `offset
//   lex_filenum ss_type w_cnt word lex_id … p_cnt [symbol offset pos
//   source/target]… | gloss`. w_cnt is hex; `@` and `@i` point to hypernyms.
// Words in both use `_` for spaces.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

import { closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where `npm run wordnet:install` puts WordNet's files. */
export const WORDNET_DICT = fileURLToPath(new URL("../../tools/wordnet/node_modules/wordnet-db/dict/", import.meta.url));

/** How far up the hypernyms go: "giraffe" reaches "entity" in 15 steps. */
const MAX_DEPTH = 30;

export type WordNetEntry = {
  synonyms: string[]; // the other words of the most common sense, e.g. ["camelopard", "Giraffa camelopardalis"]
  broader: string[]; // every word above that sense, e.g. ["ruminant", …, "mammal", …, "entity"]
};

export type WordNet = {
  /** The most common noun sense of `word`, or null if WordNet doesn't know it. */
  lookup(word: string): WordNetEntry | null;
};

type Synset = { words: string[]; hypernyms: number[] };

const lemmaOf = (word: string) => word.trim().toLowerCase().replace(/\s+/gu, "_");
const spaced = (word: string) => word.replace(/_/gu, " ");

/** One line of data.noun, parsed. Exported for tests. */
export function parseSynset(line: string): Synset {
  const fields = line.split(" | ")[0]!.trim().split(/\s+/u);
  // `offset lex_filenum n w_cnt`: anything else (a license line, a bad offset) isn't a synset.
  if (!/^\d{8}$/u.test(fields[0] ?? "") || fields[2] !== "n" || !/^[0-9a-f]{2}$/u.test(fields[3] ?? "") || fields[3] === "00") {
    throw new Error(`WordNet: bad synset line "${line.slice(0, 40)}"`);
  }
  const wordCount = Number.parseInt(fields[3]!, 16);
  const words: string[] = [];
  for (let i = 0; i < wordCount; i++) words.push(spaced(fields[4 + 2 * i] ?? ""));
  let at = 4 + 2 * wordCount;
  const pointerCount = Number(fields[at++]);
  const hypernyms: number[] = [];
  for (let i = 0; i < pointerCount; i++, at += 4) {
    const [symbol, offset, pos] = [fields[at], fields[at + 1], fields[at + 2]];
    if ((symbol === "@" || symbol === "@i") && pos === "n") hypernyms.push(Number(offset));
  }
  return { words: words.filter(Boolean), hypernyms };
}

/**
 * Opens WordNet's noun files in `dir`. The index is read on the first lookup
 * (about 5 MB); synsets are read one at a time, by offset.
 */
export function openWordNet(dir: string): WordNet {
  let index: Map<string, number> | null = null;
  const cache = new Map<number, Synset>();

  const firstSense = (lemma: string): number | undefined => {
    if (index === null) {
      index = new Map();
      for (const line of readFileSync(join(dir, "index.noun"), "utf8").split("\n")) {
        if (line === "" || line.startsWith(" ")) continue; // the license header starts with spaces
        const fields = line.trim().split(/\s+/u);
        const pointerCount = Number(fields[3]);
        // lemma pos synset_cnt p_cnt [ptr × p_cnt] sense_cnt tagsense_cnt offset…
        const first = fields[4 + pointerCount + 2];
        if (fields[0] !== undefined && first !== undefined) index.set(fields[0], Number(first));
      }
    }
    return index.get(lemma);
  };

  const synset = (offset: number): Synset => {
    const known = cache.get(offset);
    if (known) return known;
    const fd = openSync(join(dir, "data.noun"), "r");
    try {
      // Lines vary a lot (a common word lists hundreds of pointers): read until the newline.
      let text = "";
      const chunk = Buffer.alloc(4096);
      for (let at = offset; !text.includes("\n"); at += chunk.length) {
        const read = readSync(fd, chunk, 0, chunk.length, at);
        if (read === 0) break;
        text += chunk.toString("latin1", 0, read);
      }
      const parsed = parseSynset(text.split("\n")[0]!);
      cache.set(offset, parsed);
      return parsed;
    } finally {
      closeSync(fd);
    }
  };

  return {
    lookup(word) {
      const lemma = lemmaOf(word);
      const offset = firstSense(lemma);
      if (offset === undefined) return null;
      const sense = synset(offset);
      const broader = new Set<string>();
      const seen = new Set<number>([offset]);
      let level = sense.hypernyms;
      for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth++) {
        const next: number[] = [];
        for (const up of level) {
          if (seen.has(up)) continue;
          seen.add(up);
          const s = synset(up);
          s.words.forEach((w) => broader.add(w));
          next.push(...s.hypernyms);
        }
        level = next;
      }
      return {
        synonyms: sense.words.filter((w) => lemmaOf(w) !== lemma),
        broader: [...broader],
      };
    },
  };
}

/** WordNet from tools/wordnet/, or null if `npm run wordnet:install` hasn't been run. */
export function loadWordNet(dir = WORDNET_DICT): WordNet | null {
  return existsSync(join(dir, "index.noun")) && existsSync(join(dir, "data.noun")) ? openWordNet(dir) : null;
}
