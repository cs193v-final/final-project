"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { correctStreak, STREAK_SHOWN_FROM } from "@/game/feedback";
import type { GameError, GameResult } from "@/game/game-result";
import type { GameAction, GameView } from "@/game/types";
import { FinalScore } from "./FinalScore";
import { ScoreHeader } from "./LiveScore";
import { finalScoreLabels, learnAnswer, type KnownAnswers } from "./practice";
import { unlockAudio } from "./sound";
import { SoundToggle } from "./SoundToggle";
import { StreakChip, TimedRound } from "./TimedRound";
import { Button, ButtonLink } from "../ui/controls";

export type PracticeGameProps = {
  /** The game from the URL (`/play?game=<id>`), loaded on the server; null starts a new one. */
  initial: GameResult | null;
  /** Server Actions (src/app/play/actions.ts). Props, so tests can pass in-memory ones. */
  start: () => Promise<GameResult>;
  act: (gameId: string, action: GameAction, revision: number) => Promise<GameResult>;
  get: (gameId: string) => Promise<GameResult>;
  /** Where a started game lives, so a refresh resumes it. Default: `/play?game=<id>`. */
  gameHref?: (gameId: string) => string;
  /** Whether the final score offers Play again. The daily (#58) is one game per day: false, with `afterFinish`. */
  replay?: boolean;
  afterFinish?: ReactNode | ((view: GameView) => ReactNode);
  /** The final score's heading. Default: "Practice complete". Stanford mode (#65): "Stanford complete"; the daily: "Daily complete" (#335). */
  finishedTitle?: string;
  /**
   * For a mode that can't start over (the daily, one game per day): what to
   * say when this game can't be loaded anymore (`unreadable`, #164). Then
   * there's no "Start a new game", only a link to practice. Practice leaves it
   * out and offers a new game.
   */
  lostGameMessage?: string;
};

const playHref = (gameId: string) => `/play?game=${encodeURIComponent(gameId)}`;

const PROBLEMS: Record<GameError, string> = {
  "not-found": "We couldn't find that game. It may have been started in another browser.",
  invalid: "That didn't work. Please try again.",
  "guess-limit": "That's the most guesses one image allows. This image ends when its time runs out.",
  conflict: "This game was updated since you last saw it, so it was reloaded.",
  "rate-limited": "You're going faster than we allow right now. Please wait a while (up to an hour), then try again.",
  unavailable: "Couldn't reach the server. Check your connection and try again, or reload the page.",
  unreadable: "This game can't be loaded anymore. That's a problem on our side, not yours. Start a new one.",
};

/**
 * The practice game, and the daily (#58) and Stanford mode (#65) through
 * `DailyPlay` and `StanfordGame`: timed rounds (#255) on the round screen
 * (`TimedRound`, #256) with each puzzle's effect (#257), then the final score
 * (`FinalScore`). The game runs on the server (#54): every move is a
 * Server Action that returns a `GameView`, and this component only renders
 * that view. It never sees answers before a round ends, and it doesn't score
 * anything: the round screen shows `scoreAt` of the server's elapsed time,
 * counted on with this browser's clock, and when that reaches the limit it
 * asks the server (`get`), which ends the round.
 */
export function PracticeGame({
  initial,
  start,
  act,
  get,
  gameHref = playHref,
  replay = true,
  afterFinish,
  finishedTitle,
  lostGameMessage,
}: PracticeGameProps) {
  const [view, setView] = useState<GameView | null>(initial?.ok ? initial.view : null);
  // The latest view, updated as soon as a result arrives. `send` reads the
  // game id and revision from here rather than from `view`, which only
  // updates on the next render: a click in between would otherwise send the
  // old revision and get a false conflict (#107).
  const latest = useRef<GameView | null>(initial?.ok ? initial.view : null);
  const [problem, setProblem] = useState<GameError | null>(initial && !initial.ok ? initial.error : null);
  const [answers, setAnswers] = useState<KnownAnswers>(() => (initial?.ok ? learnAnswer({}, initial.view) : {}));
  const startedOnMount = useRef(false);
  // One Server Action at a time. The ref ignores a second click in the same
  // tick (before React re-renders); `pending` marks the controls as disabled.
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  // False once the player has left /play (e.g. "← Home" while a game is
  // starting). Results that arrive after that are ignored, so they can't
  // rewrite the URL of the page the player is on now.
  const mounted = useRef(false);
  // True once the player has started to leave this page (a link to another
  // page, or Back/Forward), while it's still mounted: the next page may still
  // be loading. A start that finishes then mustn't put `?game=` in the URL:
  // Next folds `replaceState` into its router, which would replace the
  // navigation in progress and pull the player back here (#316).
  const leaving = useRef(false);

  /**
   * Run one server round trip, unless one is already running. A Server Action
   * can also reject (offline, or "Failed to find Server Action" after a
   * redeploy); that shows `unavailable` with a way to retry instead of hanging.
   */
  async function exclusive(task: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      await task();
    } catch {
      if (mounted.current) setProblem("unavailable");
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }

  // The round screen plays the sounds and haptics itself, on the changes it sees.
  function show(result: GameResult) {
    if (!result.ok) {
      setProblem(result.error);
      return;
    }
    setProblem(null);
    latest.current = result.view;
    setView(result.view);
    setAnswers((known) => learnAnswer(known, result.view));
  }

  function newGame() {
    // A new start (Play again, Try again): any earlier "leaving" was cancelled, so it doesn't stick.
    leaving.current = false;
    return exclusive(async () => {
      const result = await start();
      if (!mounted.current) return;
      if (result.ok) {
        setAnswers({});
        // Put the game in the URL, so a refresh resumes it (the page loads it
        // with getGame), unless the player is on the way to another page.
        if (!leaving.current) window.history.replaceState(null, "", gameHref(result.view.gameId));
      }
      show(result);
    });
  }

  function send(action: GameAction) {
    if (view === null || inFlight.current) return Promise.resolve();
    // Blank guesses never get here: the round screen asks for a guess first.
    // Called from a click or a submit, which is what lets the browser play the result's sound.
    unlockAudio();
    return exclusive(async () => {
      const current = latest.current;
      if (current === null) return;
      const { gameId, revision } = current;
      const result = await act(gameId, action, revision);
      if (!mounted.current) return;
      if (!result.ok && result.error === "conflict") {
        // The game changed since this view (another tab, or a lost response), so this action wasn't applied.
        // Show the game as it is now and let the player decide again.
        const fresh = await get(gameId);
        if (!mounted.current) return;
        show(fresh);
        if (fresh.ok) setProblem("conflict");
        return;
      }
      show(result);
    });
  }

  /** Ask the server for the game as it is now: at the time limit, it ends the round (#255). */
  function refresh() {
    return exclusive(async () => {
      const current = latest.current;
      if (current === null) return;
      const result = await get(current.gameId);
      if (!mounted.current) return;
      show(result);
    });
  }

  // Set in its own effect, so React's development-mode mount → unmount →
  // mount leaves it true (and the one start below still counts).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Notice the player leaving before the next page has loaded (#316): a
  // plain click on a link to another page here, or Back/Forward.
  useEffect(() => {
    // Shown again (Next keeps a page's state when you come back to it): not leaving anymore.
    leaving.current = false;
    const here = window.location.pathname;
    function onClick(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target !== "" && link.target !== "_self")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin === window.location.origin && to.pathname !== window.location.pathname) leaving.current = true;
    }
    function onPopState() {
      // Only Back/Forward to another page: a same-page #fragment link (like
      // "Skip to content") fires popstate too, and must not count (review of #322).
      if (window.location.pathname !== here) leaving.current = true;
    }
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  // No game in the URL: start one. The ref keeps React's development-mode
  // double effect from starting two.
  useEffect(() => {
    if (initial !== null || startedOnMount.current) return;
    startedOnMount.current = true;
    void newGame();
    // Only on mount: later renders get new props when the server re-renders the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A lost game (#164) in a mode that can't start over gets that mode's message.
  const lost = problem === "unreadable" && lostGameMessage !== undefined;
  const message = problem === null ? null : lost ? lostGameMessage : PROBLEMS[problem];
  // What a lost game offers: a new one, or (one game per day) practice.
  const lostAction = lost ? (
    <ButtonLink href="/play">Play practice</ButtonLink>
  ) : (
    <Button disabled={pending} onClick={() => void newGame()}>
      Start a new game
    </Button>
  );

  const alert = problem && view ? (
    <div className="flex flex-col items-center gap-2">
      <p role="alert" className="text-center text-sm text-rust">
        {message}
      </p>
      {problem === "unreadable" ? lostAction : null}
      {problem === "unavailable" ? (
        // After a redeploy only a reload fixes "Failed to find Server Action".
        // Always underlined: it sits next to the message, and on a touch screen
        // there's no hover to show it can be pressed.
        <Button variant="quiet" onClick={() => window.location.reload()} className="text-sm underline">
          Reload the page
        </Button>
      ) : null}
    </div>
  ) : null;

  if (view === null) {
    if (problem === null) {
      return <p className="text-zinc-600 dark:text-zinc-400">Starting a new game…</p>;
    }
    return (
      <div className="flex flex-col items-center gap-3 text-center">
        <p role="alert">{message}</p>
        {problem === "unreadable" ? (
          lostAction
        ) : (
          <Button disabled={pending} onClick={() => void newGame()}>
            {problem === "not-found" ? "Start a new game" : "Try again"}
          </Button>
        )}
      </div>
    );
  }

  const round = view.round;
  if (view.finished || round === null) {
    return (
      <div className="flex w-full flex-col items-center gap-3">
        {/* The results tally with sound (#183), so the switch is on this screen too. */}
        <div className="flex w-full max-w-md justify-end">
          <SoundToggle />
        </div>
        {alert}
        <FinalScore
          puzzles={finalScoreLabels(view, answers)}
          score={{ rounds: view.results, total: view.total }}
          beatAi={view.beatAi}
          config={view.scoring}
          {...(replay ? { onPlayAgain: () => void newGame() } : {})}
          {...(finishedTitle === undefined ? {} : { title: finishedTitle })}
          after={typeof afterFinish === "function" ? afterFinish(view) : afterFinish}
        />
      </div>
    );
  }

  // Once this round has ended, its result is the last one scored.
  const over = round.state === "correct" || round.state === "timedOut";
  const roundResult = over ? view.results[round.position - 1] : undefined;
  const lastWrongGuess = view.lastOutcome?.kind === "incorrect" ? view.lastOutcome.normalizedGuess : undefined;
  const suggestion = view.lastOutcome?.kind === "incorrect" ? view.lastOutcome.suggestion : undefined;

  // Rounds guessed in a row, this one included once it's over. A time-out ends it.
  const streak = correctStreak(view.results.map((r) => r.outcome));

  return (
    // data-game-round: a round is on screen, so the page fits the window (globals.css, #328).
    <div data-game-round className="flex min-h-0 w-full flex-col items-center gap-3" aria-busy={pending}>
      <div className="flex w-full max-w-md items-center justify-between gap-2">
        <ScoreHeader
          index={round.position - 1}
          count={round.puzzleCount}
          total={view.total}
          outcomes={view.results.map((r) => r.outcome)}
        />
        {/* Here rather than in their own row on the round screen, and compact, so the round fits the window (#328). */}
        <div className="flex items-center gap-1">
          {streak >= STREAK_SHOWN_FROM ? <StreakChip key={streak} count={streak} compact /> : null}
          <SoundToggle compact />
        </div>
      </div>

      {/* Above the round: on a tiny window the round is taller than its box, and would cover it. */}
      {alert}
      {/* key: each image gets a fresh round screen, so its clock, input and sounds start over. */}
      <TimedRound
        key={round.position}
        phase={round.state}
        imageSrc={round.imageSrc ?? null}
        effect={round.effect}
        focus={round.focus}
        seed={round.seed}
        elapsedSeconds={round.elapsedSeconds ?? 0}
        scoring={view.scoring}
        wrongGuesses={round.wrongGuesses}
        lastWrongGuess={lastWrongGuess}
        suggestion={suggestion}
        result={
          over && roundResult && round.answer !== undefined
            ? { answer: round.answer, points: roundResult.points, seconds: roundResult.seconds, credit: round.credit }
            : undefined
        }
        // Beat the AI (#278): the AI's time as a target, then how the player did.
        aiSolvedSeconds={round.aiSolvedSeconds}
        isLastRound={round.position === round.puzzleCount}
        streak={correctStreak(view.results.slice(0, round.position - 1).map((r) => r.outcome))}
        pending={pending}
        // The first round's ready screen lists the rules (#282): a player can land here straight from a share link.
        showRules={round.position === 1}
        hideTopRow
        onStart={() => void send({ type: "start" })}
        onGuess={(guess) => void send({ type: "guess", guess })}
        onNext={() => void send({ type: "next" })}
        onTimeUp={() => void refresh()}
      />
    </div>
  );
}
