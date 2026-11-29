// Beat the AI (#66, by solve time #278): did the player get a photo before
// CLIP did (#56, #257)? Owner: Darian. Pure and framework-free: the game
// server counts it for the final screen, and the round screen shows the same
// rule.
//
// The rule, in one place:
// - You beat the AI on a photo if you got it right in less time than the AI
//   first got it right (`aiSolvedSeconds`), as the screen shows the times:
//   in tenths of a second, rounded down like `formatSeconds`. So "6.4 s"
//   beats "6.5 s", and two times that both read "6.5 s" are a tie.
// - A tie is not a win. A time-out is a loss.
// - A photo without an AI result (`aiSolvedSeconds` null) doesn't count either
//   way: null means the AI never got it, but also that the solver hasn't run on
//   it yet, and those can't be told apart.
// The leaderboard's SQL (`beatAiCount` in src/db/leaderboard.ts, #62) counts
// the same way; change both together.

import type { BeatAiSummary, RoundResult } from "./types.ts";

export type AiVerdict = "beat" | "tie" | "lost" | "no-ai";

/**
 * A time in whole tenths of a second, as `formatSeconds` shows it (rounded
 * down). The leaderboard's SQL computes `floor(seconds * 10)` the same way, in
 * the same double-precision arithmetic.
 */
export function shownTenths(seconds: number): number {
  return Math.floor(Math.max(0, seconds) * 10);
}

/** How one finished round went against the AI. */
export function aiVerdict(result: Pick<RoundResult, "outcome" | "seconds">, aiSolvedSeconds: number | null): AiVerdict {
  if (aiSolvedSeconds === null) return "no-ai";
  if (result.outcome !== "correct") return "lost";
  const you = shownTenths(result.seconds);
  const ai = shownTenths(aiSolvedSeconds);
  if (you < ai) return "beat";
  return you === ai ? "tie" : "lost";
}

/** Counts a game's rounds against the AI. `aiSolvedSecondsOf` gives each puzzle's time (null: no AI result). */
export function beatAiSummary(
  results: readonly Pick<RoundResult, "puzzleId" | "outcome" | "seconds">[],
  aiSolvedSecondsOf: (puzzleId: string) => number | null,
): BeatAiSummary {
  const verdicts = results.map((r) => aiVerdict(r, aiSolvedSecondsOf(r.puzzleId)));
  return { beaten: verdicts.filter((v) => v === "beat").length, played: verdicts.filter((v) => v !== "no-ai").length };
}
