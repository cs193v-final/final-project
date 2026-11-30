// The how-to-play rules (timed rounds, #255), worded once and shared: the
// home page's "How to play" (StartScreen) and the first round's ready screen
// (#282) both show these lines, built from the game's own scoring config.
// Plain text only, so it's safe in client and server code.
import { TIMED_SCORING_CONFIG } from "./scoring-config.ts";
import type { TimedScoringConfig } from "./types.ts";

const pts = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "point" : "points"}`;

/**
 * The how-to-play steps, in order. Points are explained with the values from
 * the scoring config (#64), so a pack with its own scoring gets its own
 * numbers, instead of on every round (#146, from user test #90).
 */
export function howToPlay(config: TimedScoringConfig = TIMED_SCORING_CONFIG): readonly string[] {
  return [
    "Press Start round: the photo appears, hidden at first, and clears up as the clock runs.",
    `Type what you think it is. Right away, a correct guess scores ${pts(config.maxPoints)}; the score drops the longer you take.`,
    `Once the photo is clear (${config.revealSeconds} seconds), a correct guess still scores ${pts(config.minPoints)}.`,
    `After ${config.limitSeconds} seconds the round ends with 0. Wrong guesses cost nothing.`,
  ];
}
