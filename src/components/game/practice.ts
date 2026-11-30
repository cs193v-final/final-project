// Client-side helpers for the practice game (#54). The game itself runs on the
// server: the browser sends a `GameAction` and renders the `GameView` it gets
// back. Nothing here checks guesses or scores; it only decides what to tell
// the player. Type-only imports from src/game, so no game logic or puzzle data
// ends up in the browser bundle.
import type { GameView, Puzzle } from "@/game/types";

/** Answers seen so far, by 1-based round position. The view only has the current round's. */
export type KnownAnswers = Readonly<Record<number, string>>;

/** Remember the current round's answer once the server has revealed it. */
export function learnAnswer(known: KnownAnswers, view: GameView): KnownAnswers {
  // A finished game names every image (#58), e.g. a result loaded after a reload.
  if (view.answers !== undefined) {
    const all = Object.fromEntries(view.answers.map((answer, i) => [i + 1, answer]));
    return Object.keys(all).every((k) => known[Number(k)] === all[Number(k)]) ? known : { ...known, ...all };
  }
  const round = view.round;
  if (round?.answer === undefined || known[round.position] === round.answer) return known;
  return { ...known, [round.position]: round.answer };
}

/**
 * Rows for the final score screen: each finished round's puzzle id and its
 * answer if this tab saw it (after a refresh on the results, it didn't, so
 * the row says "Image n" instead).
 */
export function finalScoreLabels(view: GameView, known: KnownAnswers): Pick<Puzzle, "id" | "answer">[] {
  return view.results.map((r, i) => ({ id: r.puzzleId, answer: known[i + 1] ?? `Image ${i + 1}` }));
}
