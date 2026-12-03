# Squint

**Guess the picture. The less you see, the more you score.** Squint is a daily image-guessing game, our CS193V final project.

**Play it:** https://final-project-theta-hazel.vercel.app

<p align="center">
  <img src="docs/screenshots/home.webp" width="240" alt="The home screen: the Squint title, a camera on a floating island, and the daily challenge with a Play today's button, then Stanford and Practice.">
  <img src="docs/screenshots/round.webp" width="240" alt="A round four seconds in: the photo hidden behind a thermal-camera effect, 4,716 points if you guess now, 12 seconds left, and the line The AI got this at 11.5 s. Can you beat it?">
  <img src="docs/screenshots/final.webp" width="240" alt="The final score: Practice complete, 20102 out of 30000, Sharp!, You beat the AI on 3 of 3, and each photo's points and time.">
</p>

<sub>Practice mode on a phone. The photo in the middle round is a giraffe by Luca Galuzzi, via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Giraffe_Ithala_KZN_South_Africa_Luca_Galuzzi_2004.JPG) (CC BY-SA 2.5), under the thermal effect.</sub>

## How it plays

Press **Start round**: the photo appears behind an effect (pixelate, spotlight, thermal camera, swirl, zoom, tiles, kaleidoscope or shards) and clears up as the clock runs. Type what you think it is. A correct guess right away scores 10,000 points, and the score drops the longer you take. At 12 seconds the photo is clear and a correct guess still scores 100. At 15 seconds the round ends with 0. Wrong guesses cost nothing.

The server checks every guess and keeps the score, and the answer only reaches the browser once the round is over.

## Modes

- **Daily challenge** (`/daily`): five photos from one theme, the same for everyone, one game a day. A new one starts at midnight Pacific. Share your result as spoiler-free text or as an image card.
- **Stanford** (`/stanford`): campus spots, flags and mascots. Play as often as you like.
- **Practice** (`/play`): three sample photos. Play as often as you like.
- **Beat the AI** (every mode): an open-source image model (CLIP) watched each photo clear up ahead of time, frame by frame. The round shows when it named the photo ("The AI got this at 11.5 s. Can you beat it?"), and the final score counts how many you beat it on.
- **Leaderboard** (`/leaderboard`): today's daily, the top 10, with how many photos each player beat the AI on. Anyone can look. Log in before you play to be on it and to see your own rank.
- **Streaks:** how many days in a row you've played the daily, on the home screen and the daily result, once you're logged in.
- **Accounts** (`/register`, `/login`, `/account`): a username and a password. You can change your password or delete your account. Usernames are stored encrypted.

Every photo is openly licensed and credited, on its round and on `/credits` once it's been played. A person approved each one in our image picker. The game works with a keyboard and has a sound switch and an Animations switch, and it follows your system's Reduce motion setting.

## Team

| Who | What they owned |
|---|---|
| Darian (`darian07-o`) | The first six reveal effects and drawing them on the round screen; CLIP and Beat the AI (the solver, the target on each round, the count on the final score and the leaderboard); loading the photo before the clock starts; home and navigation; answer feedback; error pages; the security audit and `AI-EVALS.md`; the project brief |
| Joseph (`Joseph-G-McD`) | Puzzle packs and the seed script; the daily challenge (intro, play, result and share); the image picker (find, download, review page and export); the kaleidoscope and shards effects, and the thermal effect's final look; the photo credits page; `ENCRYPTION.md` |
| Ethan (`ethanyng`) | Accounts and encryption; scoring and the timed round screen (timer, live score, sounds, streak and speed badges); the leaderboard; the name and the Picture Island look; accessibility; the end-to-end tests; the daily's image card |
| Jacky (`Hombobow`) | The database, its schema and migrations; server-side games and timed scoring on the server; rate limits; streaks; Stanford mode; CI, the secret-scanning hooks, Vercel and Neon, and deploys; `COST-CONTROLS.md` and `SECRETS.md` |

## Docs

- [PROJECT_BRIEF.md](PROJECT_BRIEF.md): what we built, who owns what, and how the pieces fit together.
- [TECHNICAL.md](TECHNICAL.md): architecture, tools and services.
- [SECRETS.md](SECRETS.md): every secret, where it lives and how to rotate it.
- [ENCRYPTION.md](ENCRYPTION.md): what we encrypt and how.
- [COST-CONTROLS.md](COST-CONTROLS.md): the services we use (all on free plans), their limits, and our rate limits.
- [SECURITY-AUDIT.md](SECURITY-AUDIT.md): the security audit and what we fixed.
- [AI-EVALS.md](AI-EVALS.md): how we evaluated the AI behind Beat the AI: CLIP's solve times and answer matching.
- [`user-tests/`](user-tests/): notes from our user tests, one file per feature.
- [AGENTS.md](AGENTS.md): rules for coding agents.

## Running your own copy

### 1. Secret-scanning hooks
See [Setup after cloning](#setup-after-cloning) below. Do this first.

### 2. Database (Neon)
We use three separate [Neon](https://neon.tech) projects, one per tier, so dev work can never touch real data:

| Neon project | Used by | Where its credentials live |
|---|---|---|
| `final-project-dev` | local development | your `.env.local` (git- and Vercel-ignored) |
| `final-project-preview` | Vercel preview deploys | Vercel env vars only (Preview) |
| `final-project-prod` | the live site | Vercel env vars only (Production) |

Steps for local development:
1. `cp .env.example .env.local`
2. Get the **dev** connection strings: from Jacky (sent privately, never in chat/issues/commits), or from the `final-project-dev` project in the Neon console ("Connect" → "Copy .env") if you have access.
3. Paste them into `.env.local`. `DATABASE_URL` is the pooled URL (host contains `-pooler`), `DATABASE_URL_UNPOOLED` is the direct one, matching Neon's names.
4. Fill in the rest of `.env.local` (every variable in `.env.example`):

| Variable | Needed for local dev? | What it is |
|---|---|---|
| `DATABASE_URL` | yes | Pooled dev database URL: the app's queries |
| `DATABASE_URL_UNPOOLED` | yes | Direct dev database URL: migrations and the `db:*` scripts |
| `DATA_ENCRYPTION_KEY` | yes | Encrypts usernames and game states (#84). Make your own: `openssl rand -base64 32`, and keep a copy |
| `TEST_USER_PASSWORD` | only for `db:test-user` | The password for your test user (below). Never a real password |
| `RATE_LIMIT_HMAC_KEY` | no | Hashes IP addresses for rate limits (#85). Unset, each server process makes a random one. Required in preview and production |
| `CRON_SECRET` | no | Bearer token for the daily expired-row sweep, `GET /api/cron/sweep` (#154). Unset, the route refuses every request. Set it only to call the route by hand |

Preview and production have their own values of every variable, set only in Vercel.

If a tool only reads `.env` (Prisma CLI, drizzle-kit, plain `dotenv`), point it at `.env.local` instead of creating a `.env`. Either way, git and `vercel deploy` both ignore `.env*` files.

Preview and production credentials are **never** stored in files. Jacky (the deploy owner) sets them in Vercel with `vercel env add <NAME> <preview|production> --sensitive`.

Schema and migrations (#47): the schema is `src/db/schema.ts` and the SQL migrations are in `drizzle/`. After changing the schema, run `npm run db:generate` and commit the new migration. `npm run db:migrate` applies migrations to the database in `DATABASE_URL_UNPOOLED` (your dev database from `.env.local` by default). Run it again whenever a pull brings a new file in `drizzle/`. Jacky applies them to preview and production; who runs what, and when, is in [TECHNICAL.md → Database](TECHNICAL.md#database-47).

Puzzle content (#52): `npm run db:seed -- --dry-run` checks content files, and `npm run db:seed` loads the practice pack plus the private content in the git-ignored `content/` folder into your dev database. Get the private content with `gh repo clone cs193v-final/final-project-content content` (#196). Never commit daily, Stanford or lobby content. Details: [TECHNICAL.md → Content and the seed script](TECHNICAL.md#content-and-the-seed-script-52).

Daily schedule check (#223): `npm run db:daily-check` (read-only) checks that every day from today (Pacific) through today + 14 days has a daily pack with puzzles; `npm run db:daily-check -- --through 2026-12-10` picks the last day. It prints only dates and counts, so the output is safe to paste in a public comment. Exit code 0 means every day is covered, 1 means gaps, 2 means it couldn't check.

Per-pack scoring (#64): `npm run db:scoring -- show <pack-id>`, `set <pack-id> <json or file>` and `clear <pack-id>` change one pack's scoring without a redeploy. Details: [TECHNICAL.md → Database](TECHNICAL.md#database-47).

Stanford mode (#65) plays the one pack of kind `"stanford"`. Put it in a content file in `content/` (e.g. `content/stanford.json`, with its photos next to it and a `credit` on every puzzle), check it with `npm run db:seed -- --dry-run content/stanford.json`, then load it with `npm run db:seed -- content/stanford.json`. Until it's loaded, `/stanford` says the mode is coming soon. A seed may bring only one Stanford pack; to replace it with a new pack id, seed the new one and Stanford mode plays the newest.

**Making content: the image picker and Beat the AI (#56, #179, #180).** Only needed if you add puzzles. Everything these scripts write stays in the git-ignored `content/` folder (or outside the repo); each script's header comment has every option.
1. `npm run clip:install` once: installs CLIP into `tools/clip/` (about 735 MB), separately from the app. Its first run downloads the model (about 610 MB) into `tools/clip/.cache/`.
2. `npm run images:find -- --theme <theme> --answers "<answer>,<answer>"` downloads openly licensed candidate photos and their credits into `content/candidates/<theme>/`.
3. `npm run images:review`, then open http://127.0.0.1:4180: pick each photo's effect and focus point, approve or reject it, and **Export pack** to `content/<theme>.json`.
4. `npm run db:seed -- --dry-run`, then `npm run db:seed`, as above.
5. `npm run db:solve-ai -- --dry-run`, then `npm run db:solve-ai`: CLIP plays every puzzle and stores the time it solved it in (`aiSolvedSeconds`, for Beat the AI). Without `--show-guesses` it prints only ids and times; with it, the output names answers, so don't paste it anywhere public.

`npm run images:clip -- <photo> --answer "<answer>"` shows what CLIP makes of a single photo, and `npm run images:preview` cuts a photo into the older zoom levels (#57).

**Your test user (#53).** Accounts are username and password; there's no email and no password reset. To create your own test user in the dev database, put `TEST_USER_PASSWORD=<a password you don't use anywhere else>` in `.env.local`, then run `npm run db:test-user -- <username>` and log in at `/login`. An existing username is left unchanged. Usernames are stored encrypted (#84), so `.env.local` also needs `DATA_ENCRYPTION_KEY`: make your own dev key with `openssl rand -base64 32` and keep a copy somewhere safe. (Run `npm run db:migrate` first. The encryption migration refuses to run while `users` has rows: delete your old test users, then recreate them with this command.)

**Encrypted game states (#84).** Games are stored encrypted with the same `DATA_ENCRYPTION_KEY`, so `/play` needs it too. After `npm run db:migrate` brings in migration `0006`, run `npm run db:encrypt-games` once to encrypt games stored before then (it prints only counts, and is safe to run again).

### 3. Run the app
The app is [Next.js](https://nextjs.org) (see `AGENTS.md` → Stack). With Node 24+:
```bash
npm ci
npm run dev -- -H 127.0.0.1   # then open http://localhost:3000
```
`/play` keeps its games in the database (#54), so it needs `DATABASE_URL` and a migrated database: your dev database from `.env.local` works, or a Postgres on your own machine (see below).

Checks (CI runs the same ones): `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:e2e`.

**End-to-end tests** (`npm run test:e2e`, Playwright) start the app and play it in a headless browser, so they need a database too. Either run them with your `.env.local` (they then write test games to your dev database), or point them at a local Postgres; a variable set in the shell wins over `.env.local`:
```bash
DATABASE_URL_UNPOOLED=postgresql://postgres@127.0.0.1:5432/zoomout npm run db:migrate
DATABASE_URL_UNPOOLED=postgresql://postgres@127.0.0.1:5432/zoomout npm run db:seed   # optional: /play works without it
DATABASE_URL=postgresql://postgres@127.0.0.1:5432/zoomout npm run test:e2e
```
A database on localhost is reached with node-postgres and no TLS; anything else with Neon's driver (see [TECHNICAL.md → Database](TECHNICAL.md#database-47)). On your own computer, run `npx playwright install chromium` once first. In the course container, don't: `@playwright/test` is pinned to its `playwright --version`, whose Chromium is already installed.

### 4. Deploying
Deploys go through Jacky's Vercel account (free-tier limitation). See `INSTRUCTIONS.md`.

After a deploy, `BASE_URL=<url> npm run test:smoke` checks the deployed site on a desktop and a phone (#223). It's read-only unless `SMOKE_WRITE=1`. A preview behind Vercel Deployment Protection also needs `VERCEL_AUTOMATION_BYPASS_SECRET` on the command line. Don't export it, and never paste the output of a run that used it (see `playwright.smoke.config.ts`).

## Setup after cloning

Run this once in your clone. It installs [gitleaks](https://github.com/gitleaks/gitleaks) if needed and turns on the repo's git hooks:

```bash
scripts/install-gitleaks.sh
```

- **pre-commit** blocks commits that contain secrets (API keys, Postgres URLs/`PGPASSWORD`/`password=` with real values, `.env` files).
- **pre-push** scans *every* commit being pushed.

Notes:
- `npm ci` / `npm install` also turn the hooks on (the `prepare` script, `scripts/enable-hooks.sh`) and warn if gitleaks is missing, but don't install it. It does nothing in CI, on Vercel, or outside a git clone.
- Run the script on **every computer you commit from**. The hooks block all commits on a machine without gitleaks (v8.25+).
- The hooks are an early warning, not the real gate. `--no-verify` and the GitHub web editor skip them, so CI also scans for secrets.
- If gitleaks itself fails (bad config, unknown revision), the hook says so separately and doesn't report it as a secret.
- If the GitHub API rate limit blocks the "latest version" lookup, set `GITHUB_TOKEN` or pin a version: `GITLEAKS_VERSION=8.30.1 scripts/install-gitleaks.sh`.

Real secrets go in `.env.local`, which git ignores. `.env.example` shows the variable names with placeholder values.

## CI

Every pull request and every push to `main` runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml):

| Check | What it does |
|---|---|
| Secret scan + hook tests (gitleaks) | On PRs, scans the PR's commits; on `main`, scans the **full** history. A backup for hooks that weren't installed or were skipped. Then `scripts/test-hooks.sh` checks that the hooks block fake credentials (also safe to run locally) |
| Shell lint | `shellcheck` on the hook and setup scripts |
| App checks | `npm run lint`, `typecheck`, `test` and `build` for the Next.js app |
| End-to-end tests | Builds the app, starts a throwaway Postgres (service container), runs `npm run db:migrate` and `npm run db:seed`, then the Playwright tests on a desktop and a phone viewport |

CI installs a pinned gitleaks (`GITLEAKS_VERSION` + `GITLEAKS_SHA256` in `ci.yml`); update both together.

### If a real secret gets committed

1. **Rotate it first** (revoke and replace it in Neon/Vercel/etc.). Once it's pushed, assume it's leaked.
2. Remove it from the code in a new PR.
3. It still exists in old commits, so the full-history scan on `main` keeps failing. Copy the finding's **Fingerprint** from the CI log and add it to [`.gitleaksignore`](.gitleaksignore) with a comment saying what was rotated and when. A leaked Neon connection URL gives **two** findings, `postgres-connection-url` for the URL and `neon-password` for its `npg_…` password, so add both fingerprints.
