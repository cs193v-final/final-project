// The scheduled sweep (#154) on a real database (PGlite, real migrations):
// it deletes only expired sessions, rate-limit rows whose window has ended
// for every limit, and anonymous games nobody has played for a week (audit N8,
// #348), and leaves everything else.
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it } from "vitest";

import type { PgDb } from "@/db/accounts";
import * as schema from "@/db/schema";

import { ANON_GAME_MAX_AGE_MS } from "./limits";
import { RATE_LIMIT_MAX_AGE_MS, sweepExpired } from "./sweep";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

let pg: PGlite;
let db: PgDb;

beforeAll(async () => {
  pg = new PGlite();
  const client = drizzle({ client: pg, schema });
  await migrate(client, { migrationsFolder });
  db = client as unknown as PgDb;
}, 60_000);

afterAll(async () => {
  await pg.close();
});

const NOW = new Date("2026-11-17T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

it("deletes only expired sessions and rate-limit rows past the longest window", async () => {
  const [user] = await db
    .insert(schema.users)
    .values({ usernameEncrypted: "enc", usernameIndex: "idx", passwordHash: "hash" })
    .returning({ id: schema.users.id });
  if (!user) throw new Error("no user");
  await db.insert(schema.sessions).values([
    { tokenHash: "expired", userId: user.id, expiresAt: ago(1) },
    { tokenHash: "live", userId: user.id, expiresAt: new Date(NOW.getTime() + 1) },
  ]);
  await db.insert(schema.rateLimits).values([
    { key: "old", windowStart: ago(RATE_LIMIT_MAX_AGE_MS + 1), count: 3 },
    { key: "just-in-window", windowStart: ago(RATE_LIMIT_MAX_AGE_MS - 1), count: 1 },
    { key: "fresh", windowStart: NOW, count: 1 },
  ]);

  expect(await sweepExpired(db, NOW)).toEqual({ sessions: 1, rateLimits: 1, lobbies: 0, lobbyUploads: 0, anonGames: 0 });

  const sessions = await db.select({ t: schema.sessions.tokenHash }).from(schema.sessions);
  expect(sessions.map((s) => s.t)).toEqual(["live"]);
  const limits = await db.select({ k: schema.rateLimits.key }).from(schema.rateLimits);
  expect(limits.map((r) => r.k).sort()).toEqual(["fresh", "just-in-window"]);
  expect(await sweepExpired(db, NOW)).toEqual({ sessions: 0, rateLimits: 0, lobbies: 0, lobbyUploads: 0, anonGames: 0 });
});

it("deletes anonymous games last played over a week ago, with their rounds, and keeps the rest (audit N8, #348)", async () => {
  const [user] = await db
    .insert(schema.users)
    .values({ usernameEncrypted: "enc2", usernameIndex: "idx2", passwordHash: "hash" })
    .returning({ id: schema.users.id });
  if (!user) throw new Error("no user");
  await db.insert(schema.packs).values([
    { id: "pk-practice", kind: "practice", title: "P", theme: "P" },
    { id: "pk-daily", kind: "daily", title: "D", theme: "D" },
    { id: "pk-lobby", kind: "lobby", title: "L", theme: "L" },
  ]);
  await db.insert(schema.puzzles).values({
    id: "pz-1",
    answer: "Giraffe",
    imageUrl: "images/pz-1.jpg",
    focusX: 0.5,
    focusY: 0.5,
    zoomLevels: [2, 1],
    creditSource: "Someone",
    creditLicense: "CC0",
  });

  const anon = "a".repeat(64);
  const old = ago(ANON_GAME_MAX_AGE_MS + 1);
  const recent = ago(ANON_GAME_MAX_AGE_MS - 1);
  const game = async (name: string, pack: string, owner: { userId: string } | { anon: string }, updatedAt: Date, finished = false, dailyDate: string | null = null) => {
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO games (pack_id, user_id, anon_owner_hash, state_encrypted, created_at, updated_at, finished_at, daily_date)
       VALUES ($1, $2, $3, 'enc', $4, $4, $5, $6) RETURNING id`,
      [pack, "userId" in owner ? owner.userId : null, "anon" in owner ? owner.anon : null, updatedAt.toISOString(), finished ? updatedAt.toISOString() : null, dailyDate],
    );
    return [name, rows[0]!.id] as const;
  };
  const ids = new Map([
    await game("old anonymous practice", "pk-practice", { anon }, old),
    await game("old anonymous finished daily", "pk-daily", { anon }, old, true, "2026-11-09"),
    await game("recent anonymous practice", "pk-practice", { anon }, recent),
    await game("old anonymous lobby game", "pk-lobby", { anon }, old, true),
    await game("old signed-in practice", "pk-practice", { userId: user.id }, old),
    await game("old signed-in finished daily", "pk-daily", { userId: user.id }, old, true, "2026-11-08"),
  ]);
  await db.insert(schema.gameRounds).values({
    gameId: ids.get("old anonymous finished daily")!,
    position: 1,
    puzzleId: "pz-1",
    outcome: "correct",
    seconds: 3,
    wrongGuesses: 0,
    points: 900,
  });

  expect(await sweepExpired(db, NOW)).toMatchObject({ anonGames: 2 });

  const left = new Set((await db.select({ id: schema.games.id }).from(schema.games)).map((g) => g.id));
  const kept = [...ids].filter(([, id]) => left.has(id)).map(([name]) => name);
  expect(kept.sort()).toEqual(
    ["recent anonymous practice", "old anonymous lobby game", "old signed-in practice", "old signed-in finished daily"].sort(),
  );
  expect((await pg.query("SELECT 1 FROM game_rounds")).rows).toEqual([]); // cascaded with its game
  expect(await sweepExpired(db, NOW)).toMatchObject({ anonGames: 0 });
});
