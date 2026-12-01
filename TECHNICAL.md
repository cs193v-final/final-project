# Technical Overview

> **Squint**, as of Dec 1, 2026: what's on `main` and deployed. Brief on purpose (#166). The detail lives in the header comments of the files named here, and in [SECRETS.md](SECRETS.md), [ENCRYPTION.md](ENCRYPTION.md), [COST-CONTROLS.md](COST-CONTROLS.md) and [SECURITY-AUDIT.md](SECURITY-AUDIT.md). Feature PRs don't edit this file: they list "Docs to update", and a batched docs PR applies them ([AGENTS.md](AGENTS.md#shared-docs)).

## 1. Main pieces

**How a round works** (#54, timed rounds #255):

```
browser                                        server
PracticeGame ── GameAction ──► Server Action (src/app/play/actions.ts)
 (start, guess, next)            └► src/server/games.ts          owner, rate limits, error codes
                                      └► src/game/server-game.ts  rules, clock, scoring → GameView
                                           └► PgGameStore (src/db/games.ts) ──► Postgres
PracticeGame ◄── GameView, or an error code ──┘
```

- The server owns the answers, the clock and the score. The browser gets a `GameView`, which has the answer only once the round is over. `src/components/client-imports.test.ts` checks that the UI imports no puzzle data or game logic.
- **Start round** starts the server's clock. The round's photo is sent then, and the browser hides it behind the puzzle's reveal effect, which clears as the clock runs: clear at 12 s, time's up at 15 s (`TIMED_SCORING_CONFIG`). Points come from the server's elapsed time, minus a small allowance for the network (`START_GRACE_SECONDS`). A round that ran out is timed out on the next request.
- Error codes instead of exceptions: `not-found`, `invalid`, `guess-limit`, `conflict` (a stale tab, #107), `rate-limited`, `unreadable` (the player's stored game can't be decrypted, so it's lost and not retried, #164) and `unavailable` (`src/game/game-result.ts`).

**Pages** (`src/app/`):
- `/`: the mode picker, How to play and, for a logged-in player, their streak.
- `/play`: practice, the 3 practice images, as often as you like.
- `/daily`: the daily challenge (#58). An intro with the day's theme, 5 images, one game per player per day. The result screen has a spoiler-free share text and share image, per-image stats, a countdown to the next day and the streak.
- `/stanford`: Stanford mode (#65), one fixed pack, played like practice.
- `/leaderboard`: the daily leaderboard (#62), the top 10 plus your own rank.
- `/credits`: photo credits for past dailies only, never today's or a future day's (#239).
- `/login`, `/register`, `/account` (change password, delete account, #234).
- `/img/<id>.webp`: puzzle images. `/api/cron/sweep`: the daily cleanup.
- Our own 404 and error pages (`not-found.tsx`, `error.tsx`, `global-error.tsx`, #229).

**Code** (rules in [AGENTS.md](AGENTS.md#layout)):
- `src/game/`: framework-free logic, unit-tested in Node.
  - Playing: guess checking with typo tolerance (`guess.ts`), the round and its clock (`round.ts`, `round-clock.ts`), scoring (`scoring.ts`, values in `scoring-config.ts`) and the game service (`server-game.ts`).
  - Everything else: content checks (`packs.ts`, `puzzles.ts`), the daily's dates and result (`daily-date.ts`, `daily-result.ts`, `share-card.ts`), streaks, Beat the AI (`beat-ai.ts`), game feel (`feedback.ts`) and the shared types (`types.ts`, owners in the brief).
- `src/game/effects/`: the eight reveal effects (pixelate, spotlight, thermal, swirl, zoom, tiles, kaleidoscope, shards) as pure functions on pixels, so the round screen and the AI solver run the same code (#257).
- `src/components/`: the React UI. A game is `PracticeGame` → `TimedRound` (the photo's "monitor"; `EffectCanvas` draws the effect at `frameSize`, 600 px on the photo's longer side) → `FinalScore`. `DailyPlay` and `StanfordGame` wrap `PracticeGame` (#301). Shared controls and surfaces are in `ui/controls.tsx` and `ui/styles.ts`.
- `src/server/`: server-only wiring: games, the owner cookie, rate limits, the daily, Stanford mode, the leaderboard, streaks, credits, images, the sweep and security headers.
- `src/db/` (Drizzle schema, queries), `src/auth/` (accounts, sessions, passwords) and `src/crypto/` (application-level encryption). All server-only.
- `src/images/` and `scripts/`: run by people, never by the app. Cutting images, the image picker and CLIP, plus every `npm run db:*` and `images:*` command. Each script's header comment lists its options.

**Look and feel** (#183, #291, #302):
- **The "Picture Island" look:** its palette and type (Open Sans ExtraBold via `next/font`), beveled shared controls and the plum round monitor (`game/monitor.tsx`).
- **The island art** (`public/brand/island.webp`) is design art, not puzzle content. Ethan generated it with ChatGPT for our style tile, so it carries no third-party license or credit.
- **Game feel** (#283): sound effects made with Web Audio (no sound files), plus speed badges, streaks and the final rating (`src/game/feedback.ts`).
- **Accessibility** (#49, #233): WCAG 2.2 AA. There's a skip link, a "Home" link on every page and a Pause clouds switch (WCAG 2.2.2). An Animations switch can override the system's Reduce motion setting (#303): motion CSS keys off `:root[data-reduced-motion]`, which `motion-boot.ts` sets before first paint.

## 2. Tools and services

- **Next.js 16 (App Router, Cache Components), React 19, TypeScript 5.9:** deploys to Vercel with no setup, and Server Components and Server Actions keep the database and the answers on the server (#9).
- **Tailwind CSS 4:** styling.
- **Vercel (Hobby):** hosting, functions and one daily cron job. Jacky is the one deploy owner, because of free-tier limits.
- **Neon Postgres (free):** three separate projects (dev, preview, production). Everything that has to last is there, including the puzzle images.
- **Drizzle ORM and drizzle-kit:** queries are type-checked against a TypeScript schema, and migrations are plain SQL files a reviewer can read. We chose it over Prisma (a generated client, its own schema language, migrations that are harder to review) and Kysely (no schema-to-migration tool).
- **Neon's HTTP driver and node-postgres (`pg`):** Neon's driver for Neon (one HTTPS request per query, nothing to keep open between serverless calls). `pg` is used only for a Postgres on the same machine, such as CI's e2e database or a local one. The host decides which (`isLoopbackDatabaseUrl` in `src/db/tls.ts`).
- **sharp** (scripts only): cuts and re-encodes photos and strips their metadata.
- **CLIP** (`Xenova/clip-vit-base-patch32` at `6b7c523`, with transformers.js 4.3.2): used by the image picker and the Beat the AI solver (#56).
  - It runs locally, with no API key and no cost per call.
  - It installs separately into `tools/clip/` (`npm run clip:install`, about 735 MB, plus a 610 MB model download on first run), so the app's install stays small.
- **Openverse, Wikimedia Commons and the NASA Image and Video Library:** photo sources for the image picker. They're used in dev only, with no keys.
  - Every request goes through `src/images/http.ts`: the `ZoomOutPicker/1.0` User-Agent, at most 2 image downloads at once, and `Retry-After` honoured for up to 15 minutes (#327).
- **Vitest, React Testing Library and PGlite:** unit and component tests. PGlite is an in-memory Postgres; `npm test` applies every migration to it.
- **Playwright with axe-core:** end-to-end tests in headless Chromium on a desktop and a phone viewport, against a real Postgres. The accessibility checks are shared in `e2e/a11y-checks.ts`, and the final pages are covered by `e2e/a11y-modes.spec.ts` (#233). `npm run test:smoke` checks a deployed site (#223).
- **ESLint 9:** Next's rules, plus the import boundaries below.
- **GitHub Actions:** the secret scan and hook tests, shell lint, app checks (lint, typecheck, tests), and e2e on a production build with a Postgres service container. `main` merges through a merge queue. CODEOWNERS sends database, auth and crypto changes to their owners, and a test fails if a database script has no owner (#200, #242).
- **gitleaks:** secret scanning in pre-commit and pre-push hooks and in CI. `scripts/install-gitleaks.sh` installs it, and `npm install` turns the hooks on (`prepare`, #201).

## 3. Stored information

### Database (#47)

The schema is `src/db/schema.ts`, the migrations are in `drizzle/` and the owners are Jacky and Joseph. Every timestamp is `timestamptz`.

- `users`: an encrypted username, its keyed lookup hash and a password hash. No email.
- `sessions`: the hash of each session token, with its user and expiry.
- `rate_limits`: one counter per key and window (§4).
- `packs`: kind (`practice`, `daily`, `stanford` or `lobby`), title, theme, and an optional scoring override (`scoring`).
- `puzzles` (server-only): answer, accepted answers, original photo path, focus point, credit, `effect` (#258), and `ai_solved_seconds`, the time CLIP first got it while the effect played (#194). `zoom_levels` and `ai_solved_level` are left over from the zoom-out game.
- `pack_puzzles` and `daily_schedule`: a pack's puzzles in order, and which daily pack each date plays.
- `image_files` and `puzzle_images`: the cut photos' bytes under random ids, and each puzzle's image URLs (below).
- `games`: pack, owner (`user_id`, or `anon_owner_hash` for an anonymous player, never both), the encrypted state (every move and guess), `revision`, `total`, `finished_at`, and `daily_date` for a daily. Unique indexes allow one daily per owner per day.
- `game_rounds`: one row per finished round (outcome, `seconds`, wrong guesses, points). Written for every pack except practice, whose puzzles are read from the repo. Migration `0011` added `seconds`, made the old zoom-out columns optional, and ended the unfinished non-daily games of the zoom-out game (#255).

How the app uses it:
- **Only server code connects.** `src/db/index.ts` imports `server-only`, ESLint and `src/db/boundary.test.ts` keep client code out, and every connection must use TLS (§4).
- **Writes that go together** are one SQL statement, or `inOneTransaction` in `src/db/games.ts` (a batch on Neon, a transaction on `pg`).
  - A game save is one `UPDATE … WHERE revision = …` with a CTE for `game_rounds`.
  - The unfinished-games cap is exact under concurrent starts: an advisory lock and a conditional insert in one transaction (#246).
- **Stale tabs:** every `GameView` carries the game's `revision`, and an action sent from an older one isn't applied (`conflict`). The browser then reloads the game (#107).
- **Read from `games`, logged-in players only** (anonymous games never count, #58):
  - **The leaderboard** (`src/db/leaderboard.ts`, #62): each day's finished dailies by `games.total`, with competition ranks. The top 10 for a date is cached for about a minute, and your own rank is looked up per request. Each username is decrypted per entry, and no user id leaves the query.
  - **Streaks** (`src/db/streaks.ts`, `src/server/streaks.ts`, #63): the days a player finished a daily, from `games.daily_date` (the challenge date the game started on), never from timestamps.
  - **The daily's per-image stats** (`src/db/daily-stats.ts`): aggregates only, never another player's id.

**Schema changes and migrations:**
- To change the schema, edit `src/db/schema.ts`, run `npm run db:generate` and commit the new migration. Never edit a migration that has run anywhere; add a new one. `npm test` fails if the schema and the migrations disagree.
- A migration runs before the code that needs it is deployed, so the deployed code must keep working: add first, and rename or drop in a later PR.
- **Who runs them:** dev when the PR is ready (anyone may, to try it); preview before a preview deploy that needs it; production right before merging, after preview. Jacky runs preview and production.
- **Preview and production credentials** are typed at a hidden prompt for one command and never saved, e.g. `read -rs URL && DATABASE_URL_UNPOOLED="$URL" npm run db:migrate; unset URL`. The same goes for `db:seed`, `db:scoring`, `db:daily-check` and `db:solve-ai`. Dev uses `.env.local`.
- **If a migration fails,** fix forward with a new one, or restore the Neon branch to a point in time.

**Changing a pack's scoring** (#64, #174):
- **The default:** `packs.scoring` is NULL, so the pack plays `TIMED_SCORING_CONFIG` (`src/game/scoring-config.ts`).
- **An override** is JSON merged over that default and checked by `resolveScoringConfig` (`src/game/scoring-override.ts`). Every value must be a whole number from 0 to 1,000,000, so per-round points and `games.total` stay well inside Postgres `integer` columns.
- **An invalid override** never breaks a game: the pack plays the default, and a `[scoring]` line goes to the server log.
- **Commands:** `npm run db:scoring -- show|set|clear <pack-id>`, e.g. `set <pack-id> '{"maxPoints": 12000}'`.
  - It validates before writing, and picks its driver like the seed script.
  - It prints the database host, never the credentials.
  - `set` with a missing file explains itself and points to `clear`.
- **When a change applies:** only to games started after it. A game keeps the config it started with.

### Content and the seed script (#52)

- **Packs:** every mode plays a pack. The daily schedule maps a date (midnight Pacific reset, `DEFAULT_DAILY_RESET`) to a daily pack. Stanford mode plays the newest `stanford` pack, and a seed may bring at most one (#65).
- **Where content lives:**
  - Only the practice pack is in this repo (`src/puzzles/`, photos in `public/puzzles/`).
  - Daily, Stanford and lobby content lives in the private repo `cs193v-final/final-project-content`, cloned into the git-ignored `content/` folder (#196). That folder is also in `.vercelignore`.
  - Every script that reads or writes private content refuses a path git would commit (`scripts/not-committable.ts`).
- **Content files:** JSON with `puzzles`, `packs` and `schedule`. A puzzle is a `Puzzle`, plus an optional `effect`, `aiSolvedLevel` and `aiSolvedSeconds`. Checks are in `src/game/packs.ts` and `src/game/puzzles.ts`. They refuse:
  - an id or image path that contains an answer, including plurals, initials and URL-encoded names (#36, #109);
  - a license other than CC0, public domain, CC BY or CC BY-SA, or a BY credit without a URL (#240);
  - per-pack scoring (that's `db:scoring`'s job).
- **The seed script:** `npm run db:seed` (`-- --dry-run` checks without a database; `--recut`; `--no-images`).
  - It's safe to run again. Every write is an upsert, it never deletes a puzzle or a pack, and it refuses, before writing anything, a change that would break a played game (`src/db/content.ts`).
  - It never prints a failed query's parameters, which are the answers (#110).
  - Jacky loads preview and production, after their migrations (#181, #182).
- **The daily schedule check:** `npm run db:daily-check [-- --through YYYY-MM-DD]` is read-only. It checks that every day through that date has a daily pack with puzzles (exit 0: covered, 1: gaps, 2: couldn't check).

**Image picker** (#179, #180, #327). Scripts only, and everything they write stays in `content/`:
1. `npm run images:find -- --theme <theme> --answers "…" [--source openverse|nasa]`: openly licensed candidates of at least about 3,000 px. It saves only previews and details, and skips copies of a photo already saved (a difference hash, at most 8 of 64 bits apart, #268).
2. `npm run images:review`, then http://127.0.0.1:4180: a local review page.
   - It listens on 127.0.0.1 only and checks the Host header and cross-site requests.
   - A person approves each photo and picks its effect and focus point, previewed with the game's own effects (#258).
   - It exports the theme's pack to `content/<theme>.json` and `content/photos/`, with photo metadata stripped. Each theme keeps its own `pack.json` (#288).
   - Full-size originals are downloaded only when needed: on Full size, on approve, on export, or with `npm run images:fetch-approved -- --theme <theme>`.
3. `npm run db:seed`, then `npm run db:solve-ai`.

**The Beat the AI solver** (#56, #194): `npm run db:solve-ai`.
- **What it does:** CLIP watches each puzzle's effect clear up on its stored photo, a frame every half second of the round's clock. It stores the first time its top guess is the answer as `aiSolvedSeconds`, or null if it never gets it.
- **What CLIP chooses between:** the pack's own answers, added at run time, plus a committed list of generic wrong answers that's never built from real answers (`src/images/clip/labels.ts`).
- **Running it:** about a quarter of a second per frame, up to about 13 s for a puzzle CLIP never gets, so 10 to 15 minutes for all the content. It runs after the final seed, before the production load.
- **Where it shows:** comparing players' times with it on the round screen and the leaderboard is #278.

### Images (#57)

- **Cutting:** each puzzle's original is cut ahead of time (`src/images/cut.ts`, sharp) and re-encoded as WebP.
  - Photos are turned upright and never upscaled, at most 1600 × 1600 px, with all metadata dropped (including GPS, which can name a landmark).
  - Originals may be JPEG, PNG, WebP or HEIF of at most 50 megapixels, and each stored image is at most 1 MiB.
  - Timed rounds show the full photo, which is the last level the seed cuts.
- **Storage: Postgres.** `image_files` holds the bytes under a random 128-bit id, which is the secret part of the URL. No extra service or token. We chose it over Vercel Blob, whose store and token only the Vercel project owner could manage on the free tier.
- **Serving:** `GET /img/<id>.webp` (`src/server/images.ts`).
  - It's cached for a year by browsers and Vercel's CDN, so most loads never reach the database.
  - Anything but 32 hex characters plus `.webp`, or any query string, is a 404 without a database read.
- **What the server sends:** a round's photo URL only once that round has started. One URL says nothing about another.

### Expired rows (#154)

- **Schedule:** Vercel Cron calls `GET /api/cron/sweep` once a day at 04:17 UTC (`vercel.json`).
- **What it deletes:** expired sessions, and rate-limit rows older than the longest window (1 hour). It responds with only the two counts.
- **Who can call it:** only a request with `Authorization: Bearer <CRON_SECRET>`, compared in constant time. Every request gets a 401 while the variable isn't set (`src/server/sweep.ts`).

### In the browser

- **Cookies:** `zo_session` (a session), `zo_owner` (an anonymous player) and `zo_device` (a browser that logged in before, #151). All are `HttpOnly`, `SameSite=Lax`, and `Secure` over https (always on Vercel).
- **`localStorage`:** only the player's sound, animation and cloud choices (`zoomout:sound`, `zoomout:motion`, `zoomout:clouds`).
- **The daily share image** is drawn on a canvas in the browser and never uploaded (#321).

## 4. Secrets and user information

**Secrets** (the list and where each one lives: [SECRETS.md](SECRETS.md)):
- **Variables:** `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `DATA_ENCRYPTION_KEY`, `RATE_LIMIT_HMAC_KEY` and `CRON_SECRET`.
  - `TEST_USER_PASSWORD` is dev only.
  - `VERCEL_AUTOMATION_BYPASS_SECRET` is typed on the command line for a smoke test, never saved.
  - There are no API keys: the photo APIs need none, and CLIP runs locally.
- **Where they're kept:** dev values in `.env.local` (git-ignored and in `.vercelignore`). Preview and production values only in Vercel, as sensitive variables that Jacky sets. `.env.example` has names only.
- **No `NEXT_PUBLIC_` database variable,** since Next copies those into the browser's JavaScript. `src/db/env-names.test.ts` checks.
- **Leaks:** gitleaks hooks and the CI scan, with our own rules for Postgres URLs, `PGPASSWORD`, Neon passwords and `.env` files (`.gitleaks.toml`). If a secret leaks, rotate it first (README → [If a real secret gets committed](README.md#if-a-real-secret-gets-committed)).

**Data stays on the server:**
- **Database access:** only server code reaches the database (above). The browser only ever gets a `GameView`, a `PublicUser`, leaderboard entries and page data.
- **TLS:** every connection must require it (`sslmode=require`, `verify-ca` or `verify-full`), checked in `src/db/tls.ts` before any driver loads. Only a database on the same machine is exempt. Error messages never include the connection string.
- **No answers in the browser:** unit and e2e tests check that no Server Action response or page HTML has the current puzzle's answer while it's being played. Daily, Stanford and lobby content never enters the public repo.
- **Security headers on every response** (`src/server/security-headers.ts`, #105): a Content Security Policy, HSTS, `X-Frame-Options`, `nosniff` and a `Referrer-Policy`. The CSP still allows inline scripts, so it isn't an XSS defence yet (#152).

**What we store about users** (how and why it's encrypted: [ENCRYPTION.md](ENCRYPTION.md)):
- **No personal details:** a username (3 to 20 characters) and a password. No email or real name.
- **Username:** encrypted with AES-256-GCM, using a key derived for that user and column from `DATA_ENCRYPTION_KEY` (`src/crypto/vault.ts`). It's found at login by a keyed hash, and decrypted for each leaderboard entry.
- **Password:** only an argon2id hash (Node's built-in crypto, OWASP's minimum parameters, `src/auth/crypto.ts`). A login with an unknown username still runs one hash, so timing doesn't reveal which usernames exist.
- **Sessions:** the cookie holds 32 random bytes, and the database only their SHA-256.
  - They last 30 days, with at most 10 per user, and logout deletes them (`src/auth/session.ts`).
  - Changing the password or deleting the account also revokes the account's device tokens, which are bound to the stored password hash (#151, #234).
- **Games:** the state (every move and guess) is encrypted with a key for each game. `total`, `finished_at` and `game_rounds` stay plain, because leaderboards sort on them, and they're scores, not anything the player typed.
  - Every call checks the game belongs to the player, and anyone else gets "not found".
- **Anonymous players:** only the SHA-256 of their `zo_owner` cookie is stored. Their games never get streaks or leaderboard entries.
- **IP addresses:** never stored. Rate-limit keys use a keyed hash (HMAC-SHA-256 with `RATE_LIMIT_HMAC_KEY`), and an IPv6 address counts by its /64 (#150, #167).
- **Deleting an account** (#234) deletes the user, their sessions and their games. Their rate-limit rows are keyed hashes that expire with their window.
- **Logs:** failed calls are logged without query values, which could hold an owner hash, a guess or a password hash (`errorForLog` in `src/game/log-safe.ts`, `errorSummary` in `src/server/error-summary.ts`, #60, #197). Scripts follow the same rule (`scripts/error-lines.ts`).
- **At rest:** Neon encrypts all stored data, and dev, preview and production are separate projects.

### Rate limits on the game server (#85)

Values are in `src/server/limits.ts` and `src/auth/accounts.ts`, and counters in `rate_limits`, with one atomic upsert per hit, so the limits hold across serverless instances. Over a limit, nothing changes and the player is asked to wait.

- **Starting a game** (`/play`, Play again, Start on `/daily`, Stanford): 30 an hour per player, 300 an hour per IP (#241).
- **Moves and game loads:** 120 a minute per player, 600 a minute per IP.
- **Unfinished games:** at most 10 per player per pack. At the cap, starting resumes the most recent one.
- **Wrong guesses:** at most 50 per round, so a game's stored state stays bounded (#209).
- **Login:** 10 tries per username, 10 per device token and 30 per IP every 15 minutes.
  - A browser that logged into a username before counts against its own device token, so other people can't lock it out (#151). A new browser can still be locked out during an attack, which is the accepted trade-off.
- **Sign-up and account changes:** 5 sign-ups an hour per IP. 10 account changes per user and 30 per IP every 15 minutes.
- **The client's IP** comes from `x-vercel-forwarded-for`, which Vercel's edge sets. Off Vercel (`next dev`, CI), per-IP limits skip loopback or missing addresses (`src/auth/limits-address.ts`).
- **Not covered:** an attacker with many addresses, and refused requests still cost a function call and a query (see COST-CONTROLS.md). Vercel's firewall sits in front.

## 5. Open questions

- **Wrong-guess rules and the "Prototype" label** (#21): round length and the timed curve are settled, but what a wrong guess costs isn't. Decide by Dec 2, or the label stays. A pack's values can change without a deploy (#64).
- **Usernames on the leaderboard** (#62): logged-out visitors see the top 10 today (`LEADERBOARD_PUBLIC` in `src/server/leaderboard.ts`).
- **Same daily for everyone:** someone could learn the answers on a second account. The leaderboard counts only each account's first game of the day, which limits this but doesn't stop it.
- **Rotating `DATA_ENCRYPTION_KEY`:** there's no re-encryption script yet, so a leaked key means a new key and that tier's accounts wiped (SECRETS.md).
- **Leftovers from the zoom-out game:** `zoom_levels`, `ai_solved_level`, the zoom-out `SCORING_CONFIG`, `crop.ts` and the per-level cuts. Timed rounds don't use them. Removing them is a follow-up.
- **Custom lobbies** (#67, #68): the stretch goal. The backend is in review, and the create-a-round screen isn't started.
