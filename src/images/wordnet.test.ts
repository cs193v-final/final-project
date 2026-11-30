// Spec for the WordNet reader (#304): a noun's other words (its most common
// sense only) and every broader term above it, read from WordNet's own file
// format. The tests build a tiny WordNet in that format, so they don't need
// `npm run wordnet:install`; one last test checks the real files when they're
// installed. Examples use practice-pack answers only.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadWordNet, openWordNet, parseSynset, WORDNET_DICT, type WordNet } from "./wordnet.ts";

type Spec = { key: string; words: string[]; up?: { symbol: "@" | "@i"; to: string }[]; extraPointers?: number };

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/**
 * Writes data.noun and index.noun for these synsets. Offsets are 8 digits
 * wide, so every line's length is known before the offsets are.
 */
function writeWordNet(dir: string, synsets: Spec[], index: Record<string, string[]>) {
  const line = (s: Spec, offsets: Map<string, number>) => {
    const pointers = (s.up ?? []).map((p) => `${p.symbol} ${pad(offsets.get(p.to) ?? 0, 8)} n 0000`);
    // Pointers a reader must skip, like the hyponyms that make common words' lines long.
    for (let i = 0; i < (s.extraPointers ?? 0); i++) pointers.push(`~ ${pad(i, 8)} n 0000`);
    const words = s.words.map((w) => `${w} 0`).join(" ");
    return `${pad(offsets.get(s.key) ?? 0, 8)} 05 n ${s.words.length.toString(16).padStart(2, "0")} ${words} ${pad(pointers.length, 3)} ${[...pointers, "|"].join(" ")} a gloss  \n`;
  };
  const header = "  1 This software and database is being provided to you, the LICENSEE, by  \n  2 Princeton University under the following license.  \n";
  const offsets = new Map<string, number>();
  let at = header.length;
  for (const s of synsets) {
    offsets.set(s.key, at);
    at += Buffer.byteLength(line(s, offsets));
  }
  writeFileSync(join(dir, "data.noun"), header + synsets.map((s) => line(s, offsets)).join(""));
  const indexLines = Object.entries(index).map(([lemma, keys]) => `${lemma} n ${keys.length} 1 @ ${keys.length} 0 ${keys.map((k) => pad(offsets.get(k)!, 8)).join(" ")}  \n`);
  writeFileSync(join(dir, "index.noun"), header + indexLines.sort().join(""));
}

let dir: string;
let wordnet: WordNet;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "wordnet-test-"));
  writeWordNet(
    dir,
    [
      { key: "giraffe", words: ["giraffe", "camelopard", "Giraffa_camelopardalis"], up: [{ symbol: "@", to: "ruminant" }] },
      { key: "ruminant", words: ["ruminant"], up: [{ symbol: "@", to: "mammal" }], extraPointers: 400 },
      { key: "mammal", words: ["mammal", "mammalian"], up: [{ symbol: "@", to: "giraffe" }] }, // a loop must not hang the reader
      { key: "ggb", words: ["Golden_Gate_Bridge"], up: [{ symbol: "@i", to: "suspension" }] },
      { key: "suspension", words: ["suspension_bridge"], up: [{ symbol: "@", to: "bridge" }] },
      { key: "bridge", words: ["bridge", "span"] },
      { key: "card-game", words: ["bridge", "contract_bridge"] },
    ],
    { giraffe: ["giraffe"], golden_gate_bridge: ["ggb"], bridge: ["bridge", "card-game"] },
  );
  wordnet = openWordNet(dir);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("parseSynset", () => {
  it("reads a real WordNet 3.1 line: its words, with spaces, and its hypernyms", () => {
    const line =
      "02441664 05 n 03 giraffe 0 camelopard 0 Giraffa_camelopardalis 0 003 @ 02401652 n 0000 #m 02441528 n 0000 ~ 02442029 n 0000 | tallest living quadruped";
    expect(parseSynset(line)).toEqual({ words: ["giraffe", "camelopard", "Giraffa camelopardalis"], hypernyms: [2401652] });
  });

  it("refuses a line that isn't a synset", () => {
    expect(() => parseSynset("  1 This software and database")).toThrow(/bad synset line/);
  });
});

describe("openWordNet", () => {
  it("gives a word's other names and everything broader than it", () => {
    expect(wordnet.lookup("Giraffe")).toEqual({ synonyms: ["camelopard", "Giraffa camelopardalis"], broader: ["ruminant", "mammal", "mammalian"] });
  });

  it("finds a name of several words, and follows instance hypernyms", () => {
    expect(wordnet.lookup("Golden  Gate Bridge")).toEqual({ synonyms: [], broader: ["suspension bridge", "bridge", "span"] });
  });

  it("uses only the most common sense", () => {
    expect(wordnet.lookup("bridge")).toEqual({ synonyms: ["span"], broader: [] });
  });

  it("gives null for a word it doesn't know", () => {
    expect(wordnet.lookup("Strawberry")).toBeNull();
  });
});

describe("loadWordNet", () => {
  it("is null when WordNet isn't installed", () => {
    const empty = mkdtempSync(join(tmpdir(), "wordnet-missing-"));
    expect(loadWordNet(empty)).toBeNull();
    rmSync(empty, { recursive: true, force: true });
  });

  // Only where `npm run wordnet:install` has been run (not in CI).
  it.runIf(existsSync(join(WORDNET_DICT, "index.noun")))("reads the real WordNet from tools/wordnet/", () => {
    const entry = loadWordNet()!.lookup("Giraffe");
    expect(entry?.synonyms).toContain("camelopard");
    expect(entry?.broader).toContain("mammal");
  });
});
