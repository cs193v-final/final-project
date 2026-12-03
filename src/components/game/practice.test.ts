import { describe, expect, it } from "vitest";
import { TIMED_SCORING_CONFIG } from "@/game/scoring-config";
import type { GameView, PublicRound } from "@/game/types";
import { finalScoreLabels, learnAnswer } from "./practice";

function round(overrides: Partial<PublicRound> = {}): PublicRound {
  return {
    position: 1,
    puzzleCount: 2,
    state: "playing",
    elapsedSeconds: 1,
    imageSrc: "/img/1.jpg",
    effect: "pixelate",
    seed: "p1",
    focus: { x: 0.5, y: 0.5 },
    wrongGuesses: 0,
    aiSolvedSeconds: null,
    ...overrides,
  };
}

function view(r: PublicRound | null, extra: Partial<GameView> = {}): GameView {
  return {
    gameId: "g1",
    revision: 0,
    pack: { id: "pk", kind: "practice", title: "Practice", theme: "Mixed" },
    round: r,
    results: [],
    total: 0,
    finished: r === null,
    scoring: TIMED_SCORING_CONFIG,
    ...extra,
  };
}

const ENDED = { answer: "Eiffel Tower", credit: { source: "test", license: "CC0" } };

describe("learnAnswer and finalScoreLabels", () => {
  const result = (puzzleId: string) => ({
    puzzleId,
    outcome: "timedOut" as const,
    seconds: 30,
    wrongGuesses: 0,
    points: 0,
  });

  it("remembers each answer once the server reveals it, and nothing while playing", () => {
    let known = learnAnswer({}, view(round()));
    expect(known).toEqual({});
    known = learnAnswer(known, view(round({ state: "timedOut", ...ENDED })));
    known = learnAnswer(known, view(round({ position: 2, state: "correct", answer: "Big Ben" })));
    expect(known).toEqual({ 1: "Eiffel Tower", 2: "Big Ben" });
    expect(learnAnswer(known, view(round({ state: "timedOut", ...ENDED })))).toBe(known);
  });

  it("labels each finished round with its answer, or its number if this tab never saw it", () => {
    const finished = view(null, { results: [result("a"), result("b")] });
    expect(finalScoreLabels(finished, { 1: "Eiffel Tower" })).toEqual([
      { id: "a", answer: "Eiffel Tower" },
      { id: "b", answer: "Image 2" },
    ]);
  });
});
