// What the daily's share image says (#321): the result as one tile per image,
// with the player's times. No photos and no answers, so it's safe to post
// while the day is still on. Framework-free; drawn by
// src/components/daily/shareCardImage.ts.

import { roundSquare, shareDay, type ShareInput } from "./daily-result.ts";

/** A tile's colour: the share text's square for the same round. */
export type ShareCardTone = "green" | "yellow" | "orange" | "red" | "black";

export type ShareCard = {
  title: string; // "Squint daily"
  subtitle: string; // "Nov 17 · Fruit"
  tiles: { tone: ShareCardTone; label: string }[]; // label: "2.0 s", or "Missed" for a time-out
  total: string;
  outOf: string; // "out of 20000"
  versusAi: string | null; // how the game went against the AI (#278), null until the server sends it
  link: string | null; // "squint.example/daily", without the https://
};

const TONES: Record<string, ShareCardTone> = { "🟩": "green", "🟨": "yellow", "🟧": "orange", "🟥": "red", "⬛": "black" };

export function shareCard({ versusAi, ...input }: ShareInput & { versusAi: string | null }): ShareCard {
  return {
    title: `${input.gameName} daily`,
    subtitle: [shareDay(input.date), input.theme].filter(Boolean).join(" · "),
    tiles: input.rounds.map((round) => ({
      tone: TONES[roundSquare(round, input.revealSeconds)] ?? "black",
      label: round.outcome === "correct" ? `${round.seconds.toFixed(1)} s` : "Missed",
    })),
    total: String(input.total),
    outOf: `out of ${input.maxTotal}`,
    versusAi,
    link: input.url?.replace(/^https?:\/\//u, "") ?? null,
  };
}

