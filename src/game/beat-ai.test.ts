// Spec for Beat the AI by solve time (#66, #278): when a player beats the AI
// on a photo, and the count for a finished game. The leaderboard (#62)
// counts with the same rule (src/db/leaderboard.test.ts).
import { describe, expect, it } from "vitest";

import { aiVerdict, beatAiSummary, shownTenths } from "./beat-ai.ts";
import { formatSeconds } from "./round-clock.ts";

const correct = (seconds: number) => ({ outcome: "correct" as const, seconds });
const timedOut = (seconds = 15) => ({ outcome: "timedOut" as const, seconds });

describe("aiVerdict", () => {
  it("is a win when you get it right in less time than the AI", () => {
    expect(aiVerdict(correct(0), 6.5)).toBe("beat");
    expect(aiVerdict(correct(4.2), 6.5)).toBe("beat");
    expect(aiVerdict(correct(6.4), 6.5)).toBe("beat");
  });

  it("is a tie, not a win, when both times read the same on screen", () => {
    expect(aiVerdict(correct(6.5), 6.5)).toBe("tie");
    // 6.53 s shows as "6.5 s", like the AI's 6.5 s: the screen can't tell them apart.
    expect(aiVerdict(correct(6.53), 6.5)).toBe("tie");
    expect(aiVerdict(correct(0), 0)).toBe("tie");
  });

  it("is a loss when the AI was faster, or the round timed out", () => {
    expect(aiVerdict(correct(6.6), 6.5)).toBe("lost");
    expect(aiVerdict(correct(14.9), 2)).toBe("lost");
    expect(aiVerdict(timedOut(), 6.5)).toBe("lost");
    // Even a time-out against an AI that never finished inside the round.
    expect(aiVerdict(timedOut(15), 15)).toBe("lost");
  });

  it("doesn't count when the AI has no result: null is 'never' but also 'not run yet'", () => {
    expect(aiVerdict(correct(0), null)).toBe("no-ai");
    expect(aiVerdict(timedOut(), null)).toBe("no-ai");
  });

  it("agrees with the times the screen shows", () => {
    // Every player time to the millisecond (as the server scores it, #255) up to 15 s,
    // against AI times on the solver's half-second steps.
    for (const ai of [0, 0.5, 3, 6.5, 12]) {
      for (let ms = 0; ms <= 15_000; ms += 7) {
        const you = ms / 1000;
        const verdict = aiVerdict(correct(you), ai);
        const shownYou = parseFloat(formatSeconds(you));
        const shownAi = parseFloat(formatSeconds(ai));
        const expected = shownYou < shownAi ? "beat" : shownYou === shownAi ? "tie" : "lost";
        if (verdict !== expected) throw new Error(`${you} s vs the AI's ${ai} s: ${verdict}, but the screen shows ${shownYou} vs ${shownAi}`);
      }
    }
  });
});

describe("shownTenths", () => {
  it("is the time in tenths, rounded down, never below 0", () => {
    expect(shownTenths(6.5)).toBe(65);
    expect(shownTenths(6.59)).toBe(65);
    expect(shownTenths(0)).toBe(0);
    expect(shownTenths(-0.5)).toBe(0);
  });
});

describe("beatAiSummary", () => {
  it("counts the photos beaten, of the photos the AI has a result for", () => {
    const ai = new Map<string, number | null>([
      ["a", 6.5], // beaten
      ["b", 3], // a tie
      ["c", 2], // lost: timed out
      ["d", null], // no AI result
      ["e", 12], // beaten
    ]);
    const results = [
      { puzzleId: "a", ...correct(5.1) },
      { puzzleId: "b", ...correct(3.04) },
      { puzzleId: "c", ...timedOut() },
      { puzzleId: "d", ...correct(1) },
      { puzzleId: "e", ...correct(11.9) },
    ];
    expect(beatAiSummary(results, (id) => ai.get(id) ?? null)).toEqual({ beaten: 2, played: 4 });
  });

  it("is 0 of 0 for a game with no AI results", () => {
    expect(beatAiSummary([{ puzzleId: "a", ...correct(1) }], () => null)).toEqual({ beaten: 0, played: 0 });
    expect(beatAiSummary([], () => 1)).toEqual({ beaten: 0, played: 0 });
  });
});
