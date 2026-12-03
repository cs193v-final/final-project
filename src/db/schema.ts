// Database schema (#47). Owners: Jacky and Joseph together; change it only
// through a PR that both review.
//
// After changing this file, run `npm run db:generate` and commit the new SQL
// file in `drizzle/`. Never edit a migration that has already been applied
// anywhere; add a new one instead. See TECHNICAL.md → Database.
//
// This file has no "server-only" import so drizzle-kit and the tests can load
// it. Query the database only through `@/db` (src/db/index.ts), which is
// server-only.
//
// Conventions:
// - Every timestamp is `timestamptz`.
// - Users, sessions and games get random UUIDs. Packs and puzzles get opaque
//   text ids (the seed script, #52, may set its own), never derived from the
//   theme or the answer.
// - Passwords and session tokens are stored only as hashes.

import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// Type-only import (erased at runtime), so drizzle-kit doesn't need the "@/" alias.
import type { TimedScoringConfig } from "../game/types";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/**
 * Raw bytes (Postgres `bytea`); Drizzle has no built-in column for it. Handed
 * to the driver as a Buffer, which all three of ours take: node-postgres
 * natively, PGlite as a Uint8Array, and Neon HTTP turns it into `\x…` hex itself
 * (`encodeBuffersAsBytea`). Read back as a Uint8Array; a `\x…` string is also
 * understood, in case a driver returns bytea as text.
 */
const bytea = customType<{ data: Uint8Array; driverData: Buffer | Uint8Array | string }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) =>
    typeof value === "string" ? new Uint8Array(Buffer.from(value.replace(/^\\x/, ""), "hex")) : new Uint8Array(value),
});

/** Opaque text id for packs and puzzles; the seed script may supply its own. */
const opaqueId = () =>
  text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()::text`);

// ---------------------------------------------------------------------------
// Accounts (#53)
// ---------------------------------------------------------------------------

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // The username as typed (for display), encrypted with this user's key
    // (AES-256-GCM, src/crypto/vault.ts, #84). Never stored in plain text.
    usernameEncrypted: text("username_encrypted").notNull(),
    // Keyed hash (HMAC) of the lowercased username: what login looks up and
    // what keeps usernames unique ignoring case, without storing the name.
    usernameIndex: text("username_index").notNull(),
    // argon2/bcrypt hash including its salt and parameters. Never the password.
    passwordHash: text("password_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_username_index_key").on(t.usernameIndex)],
);

export const sessions = pgTable(
  "sessions",
  {
    // Hash (e.g. SHA-256) of the random token in the cookie. The token itself
    // is never stored, so a database leak doesn't hand out live sessions.
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
  ],
);

/**
 * Fixed-window counters for rate limiting login and sign-up (#53). One row per
 * key, e.g. `login:user:<HMAC of the lowercased username>` or
 * `login:ip:<HMAC of the IP>` (#84). Never what was typed, and never a raw
 * username or IP address (src/auth/accounts.ts builds the keys). A row is only useful until its window ends; expired
 * rows are reset on the next hit and swept by `deleteExpiredRateLimits`.
 */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [
    index("rate_limits_window_start_idx").on(t.windowStart),
    check("rate_limits_count_min", sql`${t.count} >= 1`),
  ],
);

// ---------------------------------------------------------------------------
// Packs and puzzles (#52, #57, #56)
// ---------------------------------------------------------------------------

/** Matches `PackKind` (#52). */
export const packKind = pgEnum("pack_kind", ["practice", "daily", "stanford", "lobby"]);

/** Matches `PuzzleEffect` and `EFFECTS` (timed-reveal redesign); schema.test.ts checks they agree. */
export const puzzleEffect = pgEnum("puzzle_effect", ["pixelate", "spotlight", "thermal", "swirl", "zoom", "tiles", "kaleidoscope", "shards"]);

export const packs = pgTable("packs", {
  id: opaqueId(),
  kind: packKind("kind").notNull(),
  title: text("title").notNull(),
  theme: text("theme").notNull(),
  // Per-pack scoring override (#64). NULL = use the default config.
  scoring: jsonb("scoring").$type<TimedScoringConfig>(),
  createdAt: createdAt(),
});

/**
 * Server-only puzzle data. Columns map to `Puzzle` (credit fields to
 * `Puzzle["credit"]`, focus and zoom levels to `Puzzle["reveal"]`).
 */
export const puzzles = pgTable(
  "puzzles",
  {
    id: opaqueId(),
    answer: text("answer").notNull(),
    acceptedAnswers: text("accepted_answers")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // The full image. Per-level images are in `puzzle_images` (#57).
    imageUrl: text("image_url").notNull(),
    focusX: doublePrecision("focus_x").notNull(),
    focusY: doublePrecision("focus_y").notNull(),
    // Index 0 = tightest crop, last = full image (same as `Puzzle`).
    zoomLevels: doublePrecision("zoom_levels").array().notNull(),
    creditSource: text("credit_source").notNull(),
    creditLicense: text("credit_license").notNull(),
    creditUrl: text("credit_url"),
    // First reveal level at which the AI got it (#56). NULL = it never did,
    // or the solver hasn't run yet.
    aiSolvedLevel: integer("ai_solved_level"),
    // How the photo is hidden while the round's clock runs (timed-reveal
    // redesign). NULL = not chosen yet.
    effect: puzzleEffect("effect"),
    // Beat the AI by solve time (#257): seconds into the round when the AI
    // first got it, watching the effect. NULL = it never did, or the solver
    // hasn't run yet.
    aiSolvedSeconds: doublePrecision("ai_solved_seconds"),
    createdAt: createdAt(),
  },
  (t) => [
    check("puzzles_focus_x_range", sql`${t.focusX} BETWEEN 0 AND 1`),
    check("puzzles_focus_y_range", sql`${t.focusY} BETWEEN 0 AND 1`),
    // Zoom levels follow the loader's rules (`parseZoomLevels` in
    // src/game/puzzles.ts) as far as a CHECK can: a plain 1-based list, at
    // least 2 levels, the last one 1 (the full image), and every level a
    // finite number >= 1 with no NULLs. `'Infinity' > ALL` also rejects NaN,
    // which Postgres sorts above every number, and the NULL test is needed
    // because `1 <= ALL` is NULL (so passes) for a list with a NULL in it.
    // "Each level smaller than the one before" can't be a CHECK (it would
    // have to loop over the list); the seed script (#52) runs every puzzle
    // through `parsePuzzles` before inserting it.
    check(
      "puzzles_zoom_levels_valid",
      sql`array_ndims(${t.zoomLevels}) = 1 AND array_lower(${t.zoomLevels}, 1) = 1 AND cardinality(${t.zoomLevels}) >= 2 AND ${t.zoomLevels}[cardinality(${t.zoomLevels})] = 1 AND array_position(${t.zoomLevels}, NULL) IS NULL AND 1 <= ALL(${t.zoomLevels}) AND 'Infinity'::double precision > ALL(${t.zoomLevels})`,
    ),
    check(
      "puzzles_ai_solved_level_range",
      sql`${t.aiSolvedLevel} IS NULL OR (${t.aiSolvedLevel} >= 0 AND ${t.aiSolvedLevel} < cardinality(${t.zoomLevels}))`,
    ),
    // The loader's rule (`aiSolvedSeconds` in src/game/puzzles.ts): a finite
    // number, 0 or more. `< 'Infinity'` also rejects NaN, which Postgres sorts
    // above every number.
    check(
      "puzzles_ai_solved_seconds_range",
      sql`${t.aiSolvedSeconds} IS NULL OR (${t.aiSolvedSeconds} >= 0 AND ${t.aiSolvedSeconds} < 'Infinity'::double precision)`,
    ),
  ],
);

/**
 * One pre-cut image per reveal level (#57), so the server can hand out only the
 * current level's image. `src` is the URL the browser loads: for images cut
 * into `image_files`, `/img/<id>.webp`.
 */
export const puzzleImages = pgTable(
  "puzzle_images",
  {
    puzzleId: text("puzzle_id")
      .notNull()
      .references(() => puzzles.id, { onDelete: "cascade" }),
    level: integer("level").notNull(),
    src: text("src").notNull(),
    width: integer("width"),
    height: integer("height"),
  },
  (t) => [
    primaryKey({ columns: [t.puzzleId, t.level] }),
    // 0-based, like the index into `puzzles.zoom_levels`. The upper bound
    // (level < number of zoom levels) would need to read the puzzle row, which
    // a CHECK can't do. Whatever loads per-level images (#57) must check it.
    check("puzzle_images_level_min", sql`${t.level} >= 0`),
  ],
);

/**
 * The bytes of each cut level image (#57), served by `GET /img/<id>.webp`.
 *
 * The id is 32 random hex characters (128 bits) and is the only thing that
 * protects an image: the server sends a level's URL only once the player has
 * reached it, and one level's id says nothing about another's. So ids are
 * never derived from the puzzle, the level or the answer.
 */
export const imageFiles = pgTable(
  "image_files",
  {
    id: text("id").primaryKey(),
    // Whose image this is, so re-cutting a puzzle can drop its old files, and
    // deleting a puzzle deletes them. Never sent to the browser.
    puzzleId: text("puzzle_id")
      .notNull()
      .references(() => puzzles.id, { onDelete: "cascade" }),
    contentType: text("content_type").notNull(),
    bytes: bytea("bytes").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("image_files_puzzle_id_idx").on(t.puzzleId),
    check("image_files_id_format", sql`${t.id} ~ '^[0-9a-f]{32}$'`),
    check("image_files_content_type", sql`${t.contentType} IN ('image/webp')`),
  ],
);

/** A pack's puzzles in play order. `position` is 1-based, like `PublicRound.position`. */
export const packPuzzles = pgTable(
  "pack_puzzles",
  {
    packId: text("pack_id")
      .notNull()
      .references(() => packs.id, { onDelete: "cascade" }),
    // RESTRICT: a puzzle that is in a pack can't be deleted by accident.
    puzzleId: text("puzzle_id")
      .notNull()
      .references(() => puzzles.id, { onDelete: "restrict" }),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.packId, t.position] }),
    unique("pack_puzzles_pack_puzzle_key").on(t.packId, t.puzzleId),
    index("pack_puzzles_puzzle_id_idx").on(t.puzzleId),
    check("pack_puzzles_position_min", sql`${t.position} >= 1`),
  ],
);

/** Which pack is a given day's daily challenge (`DailyEntry`, #58). */
export const dailySchedule = pgTable(
  "daily_schedule",
  {
    // The day in the reset time zone (midnight Pacific, #58). `mode: "string"` keeps
    // it as "YYYY-MM-DD", with no time-zone conversion in JavaScript.
    date: date("date", { mode: "string" }).primaryKey(),
    packId: text("pack_id")
      .notNull()
      .references(() => packs.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [index("daily_schedule_pack_id_idx").on(t.packId)],
);

// ---------------------------------------------------------------------------
// Server-side games (#54)
// ---------------------------------------------------------------------------

export const games = pgTable(
  "games",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    packId: text("pack_id")
      .notNull()
      .references(() => packs.id, { onDelete: "restrict" }),
    // Logged-in owner. Deleting the account deletes its games.
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    // Hash of an anonymous-player cookie, IF anonymous play is allowed (open
    // decision, #54/#62). Never the raw cookie value.
    anonOwnerHash: text("anon_owner_hash"),
    // Full serialized server-side game state, so #54 can resume a game across
    // requests. Its shape is owned by #54; the browser never sees it.
    // Encrypted since #84: new and saved games write only `stateEncrypted`
    // and set this to NULL. It's kept for games written before then, until
    // `npm run db:encrypt-games` has run on every tier; a later migration
    // drops it.
    state: jsonb("state"),
    // The state, encrypted (#84): AES-256-GCM with a key for this game, from
    // its id (src/db/game-state-key.ts, src/crypto/vault.ts), so it can't be
    // read without DATA_ENCRYPTION_KEY or moved to another game. The key
    // doesn't check ownership: server-game does that on every call.
    stateEncrypted: text("state_encrypted"),
    // Optimistic concurrency for #54: a save is `UPDATE ... WHERE id = $1 AND
    // revision = $2` and bumps it, so two fast requests can't both apply.
    // Works without interactive transactions (the Neon HTTP driver has none).
    revision: integer("revision").notNull().default(0),
    total: integer("total").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // The daily challenge this game is (#58): the day it was started for, in
    // the reset time zone. NULL for practice, Stanford and lobby games. Stored
    // when the game starts, so a game started at 23:59 counts for that day,
    // and changing the reset time later doesn't move past games (#63).
    dailyDate: date("daily_date", { mode: "string" }),
  },
  (t) => [
    // One daily game per owner per day (#58). For logged-in players this is
    // the rule; an anonymous owner is one browser cookie, so a private window
    // is a new owner (the brief says so).
    uniqueIndex("games_daily_user_key")
      .on(t.userId, t.dailyDate)
      .where(sql`${t.dailyDate} IS NOT NULL AND ${t.userId} IS NOT NULL`),
    uniqueIndex("games_daily_anon_key")
      .on(t.anonOwnerHash, t.dailyDate)
      .where(sql`${t.dailyDate} IS NOT NULL AND ${t.anonOwnerHash} IS NOT NULL`),
    index("games_user_id_created_at_idx").on(t.userId, t.createdAt),
    index("games_anon_owner_hash_idx").on(t.anonOwnerHash),
    // Leaderboards (#62): finished games of a pack, by score.
    index("games_finished_pack_id_total_idx")
      .on(t.packId, t.total)
      .where(sql`${t.finishedAt} IS NOT NULL`),
    // Daily leaderboard (#62, #206): a day's finished games by logged-in
    // players, best score first. Serves the top list and the rank count in
    // src/db/leaderboard.ts.
    index("games_daily_date_total_idx")
      .on(t.dailyDate, t.total.desc().nullsFirst())
      .where(sql`${t.finishedAt} IS NOT NULL AND ${t.userId} IS NOT NULL`),
    check("games_single_owner", sql`${t.userId} IS NULL OR ${t.anonOwnerHash} IS NULL`),
    // Exactly one copy of the state: plain (written before #84) or encrypted.
    check("games_one_state", sql`(${t.state} IS NULL) <> (${t.stateEncrypted} IS NULL)`),
  ],
);

/**
 * Matches `RoundResult["outcome"]` ("correct" | "timedOut", #255), plus
 * "skipped", which only rounds played before timed rounds have.
 */
export const roundOutcome = pgEnum("round_outcome", ["correct", "skipped", "timedOut"]);

/**
 * One finished round. Columns match `RoundResult`: `seconds` and `points`
 * (timed rounds, #255). Rounds played before timed rounds (migration 0009)
 * keep their old values instead: `seconds` is NULL and the zoom-out columns
 * (`reveal_level_reached`, `base_points`, `reveal_penalty`,
 * `wrong_guess_penalty`) are set. A timed round leaves those NULL. Either way
 * `points` is the round's score, which is all the leaderboard and the daily
 * stats read.
 */
export const gameRounds = pgTable(
  "game_rounds",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    position: integer("position").notNull(), // 1-based
    puzzleId: text("puzzle_id")
      .notNull()
      .references(() => puzzles.id, { onDelete: "restrict" }),
    outcome: roundOutcome("outcome").notNull(),
    /** Server time from the start to the correct guess, or the limit for a time-out (#255). NULL on old rounds. */
    seconds: doublePrecision("seconds"),
    wrongGuesses: integer("wrong_guesses").notNull(),
    points: integer("points").notNull(),
    // Old rounds only (zoom out and skip, before #255); NULL on timed rounds.
    revealLevelReached: integer("reveal_level_reached"),
    basePoints: integer("base_points"),
    revealPenalty: integer("reveal_penalty"),
    wrongGuessPenalty: integer("wrong_guess_penalty"),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.gameId, t.position] }),
    index("game_rounds_puzzle_id_idx").on(t.puzzleId),
    check("game_rounds_position_min", sql`${t.position} >= 1`),
    check("game_rounds_reveal_level_min", sql`${t.revealLevelReached} >= 0`),
    check("game_rounds_wrong_guesses_min", sql`${t.wrongGuesses} >= 0`),
    check("game_rounds_seconds_min", sql`${t.seconds} >= 0`),
    // A round is either timed (seconds, no zoom-out values) or old (all zoom-out values, no seconds).
    check(
      "game_rounds_timed_or_old",
      sql`(${t.seconds} IS NOT NULL AND ${t.revealLevelReached} IS NULL AND ${t.basePoints} IS NULL AND ${t.revealPenalty} IS NULL AND ${t.wrongGuessPenalty} IS NULL) OR (${t.seconds} IS NULL AND ${t.revealLevelReached} IS NOT NULL AND ${t.basePoints} IS NOT NULL AND ${t.revealPenalty} IS NOT NULL AND ${t.wrongGuessPenalty} IS NOT NULL)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Custom lobbies (#67)
// ---------------------------------------------------------------------------
//
// A lobby is a pack of kind "lobby" (`packs`), whose 3-5 puzzles are ordinary
// `puzzles` rows with their photo in `puzzle_images` / `image_files`, so the
// server game (#54), images (#57) and `game_rounds` work unchanged. Lobbies
// play timed rounds (#254), so each puzzle stores one image, the whole photo
// (both of its placeholder zoom levels point to it, see
// `LOBBY_PUZZLE_ZOOM_LEVELS` in src/db/lobbies.ts), and an optional `effect`.
// What differs is that it's user data (#84):
// - The answers are only in `lobby_puzzles.answers_encrypted`. The puzzle row's
//   `answer` is '' and `accepted_answers` is empty; src/server/games.ts fills
//   them in from here, and only for a lobby that can still be played.
// - The photo's bytes in `image_files` are encrypted (`Vault.encryptBytes`),
//   and `/img/<id>.webp` serves them only while the lobby can be played.
// - The share code is stored only as a keyed hash (to look it up) and
//   encrypted for its owner (to show it again), never in plain text.
// Deleting a lobby is a sequence of statements (`purgeLobby` in
// src/db/lobbies.ts), not one cascade: games, then puzzles, then the pack,
// whose deletion removes the lobby row.

export const lobbies = pgTable(
  "lobbies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // SET NULL, not CASCADE: deleting an account can't delete the lobby's
    // pack, puzzles and games in one statement, so the lobby is hidden at once
    // (no owner) and the sweep deletes the rest.
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    // Deleting the pack (the last step of `purgeLobby`) deletes this row.
    packId: text("pack_id")
      .notNull()
      .references(() => packs.id, { onDelete: "cascade" }),
    // Keyed hash (HMAC, `Vault.blindIndex("lobbies.code", ...)`) of the
    // normalized code: what joining looks up. Never the code itself.
    codeIndex: text("code_index").notNull(),
    // The code, encrypted with this lobby's key, so its owner can see it again.
    codeEncrypted: text("code_encrypted").notNull(),
    createdAt: createdAt(),
    // NULL while it's being created (no transactions on Neon HTTP); only a
    // ready lobby can be played. The sweep deletes ones never finished.
    readyAt: timestamp("ready_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Set when the owner deletes it: hidden at once, purged right after (or by the sweep).
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Distinct logged-in reports so far, and when they reached REPORTS_TO_HIDE
    // from as many addresses (then hidden from everyone, kept for review until it expires).
    reportCount: integer("report_count").notNull().default(0),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("lobbies_code_index_key").on(t.codeIndex),
    uniqueIndex("lobbies_pack_id_key").on(t.packId),
    index("lobbies_owner_user_id_idx").on(t.ownerUserId),
    index("lobbies_expires_at_idx").on(t.expiresAt),
    check("lobbies_expires_after_created", sql`${t.expiresAt} > ${t.createdAt}`),
    check("lobbies_report_count_min", sql`${t.reportCount} >= 0`),
  ],
);

/** The secret part of a lobby puzzle: its answers, encrypted. One row per lobby puzzle. */
export const lobbyPuzzles = pgTable(
  "lobby_puzzles",
  {
    puzzleId: text("puzzle_id")
      .primaryKey()
      .references(() => puzzles.id, { onDelete: "cascade" }),
    lobbyId: uuid("lobby_id")
      .notNull()
      .references(() => lobbies.id, { onDelete: "cascade" }),
    // JSON `{ answer, acceptedAnswers }`, encrypted with this puzzle's key
    // (`lobby-puzzle:<puzzle id>`, field "lobby_puzzles.answers").
    answersEncrypted: text("answers_encrypted").notNull(),
  },
  (t) => [index("lobby_puzzles_lobby_id_idx").on(t.lobbyId)],
);

/**
 * One row per (lobby, reporter), so each player's report counts once. Only
 * logged-in reports count toward hiding, and only from distinct addresses
 * (`reportLobby` in src/db/lobbies.ts): an anonymous reporter is just a
 * cookie, so one person could otherwise hide a lobby from a few private windows.
 */
export const lobbyReports = pgTable(
  "lobby_reports",
  {
    lobbyId: uuid("lobby_id")
      .notNull()
      .references(() => lobbies.id, { onDelete: "cascade" }),
    // Keyed hash of the reporter (`Vault.blindIndex("lobby_reports.reporter",
    // "user:<id>" or "anon:<owner hash>")`), never the user id or cookie.
    reporterIndex: text("reporter_index").notNull(),
    // Keyed hash of the reporter's address (`Vault.blindIndex("lobby_reports.ip",
    // <requestIpHash(), itself an HMAC>)`), never the address itself.
    ipIndex: text("ip_index").notNull(),
    // Whether the reporter was logged in: only those reports count toward hiding.
    signedIn: boolean("signed_in").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.lobbyId, t.reporterIndex] })],
);

/**
 * A photo uploaded for a lobby that isn't made yet: already re-encoded (no
 * metadata, at most 1600 px) and encrypted. Creating the lobby stores it as
 * that lobby's photo and deletes it; the sweep deletes any older than a day.
 */
export const lobbyUploads = pgTable(
  "lobby_uploads",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // WebP, encrypted with this upload's key (`lobby-upload:<id>`).
    bytes: bytea("bytes").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("lobby_uploads_user_id_idx").on(t.userId),
    index("lobby_uploads_created_at_idx").on(t.createdAt),
    check("lobby_uploads_id_format", sql`${t.id} ~ '^[0-9a-f]{32}$'`),
    // MAX_STORED_UPLOAD_BYTES (src/server/lobby-images.ts, 3 MiB) plus the encryption overhead.
    check("lobby_uploads_bytes_max", sql`octet_length(${t.bytes}) <= 3145757`),
  ],
);
