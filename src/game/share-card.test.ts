import { describe, expect, it } from "vitest";

import { shareCard } from "./share-card.ts";

// Spec for the daily's share image (#321): the result with no photos and no answers.

const INPUT = {
  gameName: "Squint",
  date: "2026-11-17",
  theme: "Fruit",
  rounds: [
    { outcome: "correct", seconds: 2 },
    { outcome: "correct", seconds: 5 },
    { outcome: "correct", seconds: 12.34 },
    { outcome: "correct", seconds: 27 },
    { outcome: "timedOut", seconds: 30 },
  ],
  revealSeconds: 25,
  total: 8479,
  maxTotal: 50000,
  url: "https://example.com/daily",
  versusAi: null,
} as const;

describe("shareCard", () => {
  it("has the game, day, theme, score and link", () => {
    expect(shareCard(INPUT)).toMatchObject({
      title: "Squint daily",
      subtitle: "Nov 17 · Fruit",
      total: "8479",
      outOf: "out of 50000",
      link: "example.com/daily",
      versusAi: null,
    });
  });

  it("has one tile per image: the share text's colour, and the time in words so colour isn't the only sign", () => {
    expect(shareCard(INPUT).tiles).toEqual([
      { tone: "green", label: "2.0 s" },
      { tone: "yellow", label: "5.0 s" },
      { tone: "orange", label: "12.3 s" },
      { tone: "red", label: "27.0 s" },
      { tone: "black", label: "Missed" },
    ]);
  });

  it("copies only what it shows, so a round's puzzle id can't end up in it", () => {
    const rounds = [{ puzzleId: "pz-secret", outcome: "correct", seconds: 2, wrongGuesses: 1, points: 10 }] as const;
    expect(JSON.stringify(shareCard({ ...INPUT, rounds }))).not.toContain("pz-secret");
  });

  it("leaves out the theme and link when there are none", () => {
    const noLink: Parameters<typeof shareCard>[0] = { ...INPUT, theme: "" };
    delete noLink.url;
    expect(shareCard(noLink)).toMatchObject({ subtitle: "Nov 17", link: null });
  });
});
