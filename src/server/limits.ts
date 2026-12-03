// Rate limits and caps on the game server (#85). Every value is here, so
// COST-CONTROLS.md (#86) and TECHNICAL.md can cite one place.
//
// Counters live in Postgres (`rate_limits`, #53's `hitRateLimit`): fixed
// windows, one atomic upsert per hit, so they hold across serverless
// instances. A hit over the limit throws `RateLimitedError`, which the game
// Server Actions return as `rate-limited` (nothing else happens: no game is
// created or changed).
//
// Keys (never a raw IP address or cookie token):
//   game:start:ip:<HMAC-SHA-256 of the IP>     game:start:owner:user:<users.id>
//   game:action:ip:<HMAC-SHA-256 of the IP>    game:start:owner:anon:<anon owner hash>
//   (and game:action:owner:... the same way)
// The anonymous owner hash is already the SHA-256 of a 32-byte random token
// (src/server/owner.ts), which can't be reversed; IPs need the keyed HMAC
// (src/server/ip-key.ts).
//
// Framework-free apart from the database client, so the tests pass PGlite and
// their own clock.
import { hitRateLimit, type PgDb } from "@/db/accounts";
import { RateLimitedError } from "@/game/game-result";
import type { GameOwner } from "@/game/server-game";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export type Limit = { max: number; windowMs: number };

/**
 * The limits. A request is refused once the count in its window goes over
 * `max` (so `max` requests per window are allowed).
 *
 * Picked so normal play, a class demo behind one network, and the e2e suite
 * (every test from 127.0.0.1) never get near them: a game is 3 rounds of at
 * most a few zoom-outs, guesses and a "next", so a fast player sends about
 * 20 actions a game and a minute.
 */
export const GAME_LIMITS = {
  /** New games (and visits to /play that would start one) per player. */
  startsPerOwner: { max: 30, windowMs: HOUR },
  /** New games per IP address: also covers someone clearing cookies to get a new anonymous owner. */
  startsPerIp: { max: 300, windowMs: HOUR },
  /** Game actions (zoom out, guess, skip, next) and game loads per player. */
  actionsPerOwner: { max: 120, windowMs: MINUTE },
  /** Game actions and game loads per IP address. */
  actionsPerIp: { max: 600, windowMs: MINUTE },
} as const satisfies Record<string, Limit>;

export type LimitName = keyof typeof GAME_LIMITS;

/**
 * At most this many unfinished games per player **per pack**. Starting a pack
 * when the player already has this many of it resumes their latest one
 * instead of creating a row (see src/server/games.ts). Per pack, not in
 * total, so it can never leave a player stuck: at the cap there is always a
 * game of that same pack to resume, and abandoned games of one pack (e.g.
 * old daily packs) never block another. There's no total cap, because any
 * total cap that refuses would strand a player (unfinished games never
 * expire); rows per player are bounded by this times the packs they've
 * played, and new games by the start limits above.
 */
export const MAX_UNFINISHED_GAMES_PER_PACK = 10;

/** The owner part of a key. Same id the `games` table stores. */
export function ownerKey(owner: GameOwner): string {
  return "userId" in owner ? `user:${owner.userId}` : `anon:${owner.anonId}`;
}

async function hit(db: PgDb, name: LimitName, key: string, now: Date): Promise<void> {
  const { max, windowMs } = GAME_LIMITS[name];
  if ((await hitRateLimit(db, key, windowMs, now)) > max) throw new RateLimitedError(name);
}

/**
 * Count one hit on the IP limit, then (only if that passed) on the owner
 * limit. IP first, so a client inventing owner cookies can't create
 * `rate_limits` rows faster than its IP limit. `ipHash` is `null` when the
 * per-IP limit doesn't apply (loopback or no address off Vercel, see
 * `limitsAddress`); then only the owner limit is counted.
 */
async function hitBoth(
  db: PgDb,
  kind: "start" | "action",
  owner: GameOwner,
  ipHash: string | null,
  now: Date,
): Promise<void> {
  const [ipLimit, ownerLimit]: [LimitName, LimitName] =
    kind === "start" ? ["startsPerIp", "startsPerOwner"] : ["actionsPerIp", "actionsPerOwner"];
  if (ipHash !== null) await hit(db, ipLimit, `game:${kind}:ip:${ipHash}`, now);
  await hit(db, ownerLimit, `game:${kind}:owner:${ownerKey(owner)}`, now);
}

/** Before starting (or reusing) a game. Throws `RateLimitedError` over a limit. */
export function checkStartLimits(db: PgDb, owner: GameOwner, ipHash: string | null, now: Date): Promise<void> {
  return hitBoth(db, "start", owner, ipHash, now);
}

/** Before a game action or load. Throws `RateLimitedError` over a limit. */
export function checkActionLimits(db: PgDb, owner: GameOwner, ipHash: string | null, now: Date): Promise<void> {
  return hitBoth(db, "action", owner, ipHash, now);
}

// ---------------------------------------------------------------------------
// Custom lobbies (#67). Same counters and the same IP-first order as the
// games. Keys: lobby:<kind>:ip:<HMAC of the IP> and lobby:<kind>:owner:<ownerKey>.
// ---------------------------------------------------------------------------

const DAY = 24 * HOUR;

/** Rate limits on the lobby endpoints. Open for the team: picked so a class demo behind one network never meets them. */
export const LOBBY_LIMITS = {
  /** Photo uploads (`POST /api/lobby-uploads`): each runs sharp, so they're the most expensive call. */
  uploadsPerOwner: { max: 30, windowMs: HOUR },
  uploadsPerIp: { max: 60, windowMs: HOUR },
  /** New lobbies (each stores 3-5 photos). */
  createsPerOwner: { max: 5, windowMs: DAY },
  createsPerIp: { max: 20, windowMs: DAY },
  /** Anything that looks a code up (join, start, leaderboard, report): also stops guessing codes. */
  lookupsPerOwner: { max: 60, windowMs: HOUR },
  lookupsPerIp: { max: 300, windowMs: HOUR },
  /** Reports. */
  reportsPerOwner: { max: 10, windowMs: DAY },
  reportsPerIp: { max: 30, windowMs: DAY },
  /** Owner actions: list and delete your own lobbies. */
  managePerOwner: { max: 60, windowMs: HOUR },
  managePerIp: { max: 300, windowMs: HOUR },
  /**
   * Lobby photo loads (`GET /img/<id>.webp` for a lobby's photo), per IP only:
   * they're never CDN-cached, so each is a function call, a database read and
   * a decryption. A game shows 3-5 photos (each one file, kept by the browser
   * for an hour), so 600 an hour is a class of 30 behind one network playing
   * four fresh 5-photo lobbies; one person never comes close. Seeded images
   * are CDN-cached and not limited.
   */
  imagesPerIp: { max: 600, windowMs: HOUR },
} as const satisfies Record<string, Limit>;

/** Caps on what lobbies store (#85: anything that grows per user is capped). */
export const LOBBY_CAPS = {
  /** Lobbies one player may have at once (not deleted or expired, and ready or created in the last hour; hidden ones count). */
  lobbiesPerUser: 3,
  /** Such lobbies across everyone. */
  lobbiesTotal: 200,
  /** All lobby photos together (one image a photo, about 0.3-1.5 MB a lobby), well inside Neon's free 0.5 GB. A soft cap (see `createLobby`). */
  lobbyImageBytes: 150 * 1024 * 1024,
  /** Uploads one player may have waiting (not made into a lobby yet). */
  uploadsPerUser: 8,
  /** All waiting uploads together. Each is deleted after `UPLOAD_MAX_AGE_MS`. */
  uploadBytesTotal: 100 * 1024 * 1024,
} as const;

/** How long an upload waits to be made into a lobby before the sweep deletes it. */
export const UPLOAD_MAX_AGE_MS = DAY;

/**
 * How long an anonymous game (not a lobby's) is kept after it was last
 * played before the sweep deletes it (audit N8, #348): a week, so a player
 * who leaves a game for a few days can still come back to it. Anonymous games
 * count for no leaderboard or streak, and the daily stats only compare the
 * day just played, so nothing else needs them (`deleteStaleAnonymousGames`).
 */
export const ANON_GAME_MAX_AGE_MS = 7 * DAY;

export type LobbyLimitKind = "uploads" | "creates" | "lookups" | "reports" | "manage";

/**
 * Count one hit on a lobby endpoint: the IP limit first, then the owner's.
 * `owner` is `null` for a visitor with no owner cookie yet (only lookups
 * allow that); `ipHash` is `null` where per-IP limits don't apply
 * (`limitsAddress`). Throws `RateLimitedError` over a limit.
 */
export async function checkLobbyLimits(
  db: PgDb,
  kind: LobbyLimitKind,
  owner: GameOwner | null,
  ipHash: string | null,
  now: Date,
): Promise<void> {
  const check = async (name: keyof typeof LOBBY_LIMITS, key: string) => {
    const { max, windowMs } = LOBBY_LIMITS[name];
    if ((await hitRateLimit(db, key, windowMs, now)) > max) throw new RateLimitedError(name);
  };
  if (ipHash !== null) await check(`${kind}PerIp`, `lobby:${kind}:ip:${ipHash}`);
  if (owner !== null) await check(`${kind}PerOwner`, `lobby:${kind}:owner:${ownerKey(owner)}`);
}

/**
 * Count one lobby photo load on `lobby:images:ip:<HMAC of the IP>`
 * (`LOBBY_LIMITS.imagesPerIp`). Per IP only: the image route has no owner
 * cookie. `ipHash` is `null` where per-IP limits don't apply (`limitsAddress`).
 * Throws `RateLimitedError` over the limit.
 */
export async function checkLobbyImageLimit(db: PgDb, ipHash: string | null, now: Date): Promise<void> {
  if (ipHash === null) return;
  const { max, windowMs } = LOBBY_LIMITS.imagesPerIp;
  if ((await hitRateLimit(db, `lobby:images:ip:${ipHash}`, windowMs, now)) > max) throw new RateLimitedError("imagesPerIp");
}
