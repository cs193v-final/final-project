"use server";

// Server Actions for /daily (#58). Public POST endpoints, so the argument is
// untrusted: the browser only says which day its intro showed, and the server
// checks that it's still today. The server decides the pack. Moves and reloads
// go through /play's actions (the same game service, owner checks and puzzle
// source).

import type { DailyStats } from "@/game/daily-result";
import { RateLimitedError } from "@/game/game-result";
import { loadDailyStats, startTodaysDaily, type DailyStartResult } from "@/server/daily";
import { errorSummary } from "@/server/error-summary";

/** Start the daily for `date` (the day the intro showed), or resume the player's game for it. */
export async function startDailyAction(date: unknown): Promise<DailyStartResult> {
  return startTodaysDaily(date);
}

/**
 * How the player's finished daily of `date` compares with everyone else's who
 * played that day, image by image. `null` until it's finished. Only ever the
 * caller's own game. Counts toward the game action limits (#85, audit N7 in
 * #348). Over a limit it's `null` too, which the result screen already shows
 * as "Stats aren't available right now", and it isn't logged as an error.
 */
export async function dailyStatsAction(date: unknown): Promise<DailyStats | null> {
  try {
    return await loadDailyStats(date);
  } catch (error) {
    if (error instanceof RateLimitedError) return null;
    // One line without the query's parameters (the owner's id or hash, #60).
    console.error(`Couldn't load the daily stats: ${errorSummary(error)}`);
    return null;
  }
}
