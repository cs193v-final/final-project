import pg from "pg";

import { dailyDateFor } from "@/game/daily-date";
// The practice puzzles: the only puzzles in the public repo, so no private
// content is involved.
import practicePack from "@/puzzles/practice-pack.json" with { type: "json" };

// Test content for the daily (#58) and Stanford mode (#65), shared by the specs
// that play them. Each is made of the practice puzzles, and is left out when
// the database already has real content, so real content is never replaced.
// Every pack is named pk-e2e-daily-<date> or pk-e2e-stanford, which is how
// e2e/global-teardown.ts finds and removes them after every project. Not a
// spec: Playwright only runs `*.spec.ts`.

export const E2E_PUZZLE_IDS: string[] = practicePack.packs[0]!.puzzleIds;
export const E2E_DAILY_THEME = "Practice mix (e2e)";
export const E2E_STANFORD_THEME = "Practice photos standing in for Stanford (e2e)";
const E2E_STANFORD_PACK = "pk-e2e-stanford";

async function withClient<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function addPack(client: pg.Client, id: string, kind: "daily" | "stanford", title: string, theme: string) {
  await client.query("INSERT INTO packs (id, kind, title, theme) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING", [
    id,
    kind,
    title,
    theme,
  ]);
  for (const [i, puzzleId] of E2E_PUZZLE_IDS.entries()) {
    await client.query(
      "INSERT INTO pack_puzzles (pack_id, puzzle_id, position) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [id, puzzleId, i + 1],
    );
  }
}

/**
 * Schedule today's daily as the practice puzzles. False when today already has
 * real content (say, a dev database with the Fruit day): then it's left alone.
 * Safe to call from several specs and projects at once.
 */
export function scheduleE2eDaily(): Promise<boolean> {
  const date = dailyDateFor(new Date());
  const packId = `pk-e2e-daily-${date}`;
  return withClient(async (client) => {
    const existing = await client.query<{ pack_id: string }>("SELECT pack_id FROM daily_schedule WHERE date = $1", [date]);
    if (existing.rows[0] && existing.rows[0].pack_id !== packId) return false; // real content: leave it
    await addPack(client, packId, "daily", E2E_DAILY_THEME, E2E_DAILY_THEME);
    await client.query("INSERT INTO daily_schedule (date, pack_id) VALUES ($1, $2) ON CONFLICT (date) DO NOTHING", [
      date,
      packId,
    ]);
    return true;
  });
}

/**
 * Load the practice puzzles as the Stanford pack. False when the database
 * already has a real Stanford pack (say, the dev database once #181 is seeded).
 */
export function loadE2eStanford(): Promise<boolean> {
  return withClient(async (client) => {
    const real = await client.query("SELECT 1 FROM packs WHERE kind = 'stanford' AND id <> $1 LIMIT 1", [E2E_STANFORD_PACK]);
    if (real.rowCount !== 0) return false; // real content: leave it
    await addPack(client, E2E_STANFORD_PACK, "stanford", "Stanford (e2e)", E2E_STANFORD_THEME);
    return true;
  });
}
