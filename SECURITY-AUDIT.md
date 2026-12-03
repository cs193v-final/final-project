# Security audit

LLM security audits of the code, as the course asks (the Checkpoint 2 backend requirements, and `SECURITY-AUDIT.md` in the final deliverables). Claude (Claude Code) wrote this file; the course allows AI writing for it. Each finding is filed as a `security` issue with an owner and a priority, linked below. The final audit's findings are grouped into one issue per owner: #347 (Darian), #348 (Jacky), #349 (Ethan) and #350 (Joseph).

There are two audits:
- **[Final audit](#final-audit-2026-12-02)** (Dec 2, on the final `main`): the new findings, and the current status of every earlier one. Start here.
- **[Checkpoint 2 audit](#checkpoint-2-audit-2026-11-16-to-18)** (Nov 16–18): the first audit and its follow-up, kept as written. Their statuses are as of Nov 18.

## Final audit (2026-12-02)

**Audited:** `main` at `fe8440e`, after the last feature merge (#343). It's the commit production runs (#223).

**Status update:** 2026-12-03, on `main` at `fd58fe9`. This records which findings have been fixed since. It's taken from the merged PRs, with each fix checked in the code on `main`; it isn't a new audit. Fixes to the app's code (N2, N4, N11) reach production with its next deploy (#223), since production still runs `fe8440e`. The repo and CI fixes (N5, N6's part, N12) are in effect now.

**Method.** Four independent reviews, one per area:
- **A:** accounts, sessions, encryption and the expired-row sweep;
- **B:** game integrity and answer secrecy (the timed reveal, scoring, Beat the AI, the leaderboard, streaks);
- **C:** the public HTTP surface, caching, security headers and cost controls, across every route and Server Action;
- **D:** secrets and git history, keeping private content out of the repo, the scripts, CI and dependencies.

Each read its code in full and probed a production build (`next build`, `next start`) against a throwaway Postgres with every migration and the real content (78 puzzles in 16 packs). The probes called Server Actions over raw HTTP like an attacker's script and drove the real UI in headless Chromium. Production only got a few read-only GETs, to check its headers. Every finding below was then re-checked in the code or by a second probe before it was written down. **Verified** means confirmed in the code or by a probe; **suspected** means it depends on something we couldn't check offline, mostly Vercel's CDN. Locations (`file:line`) are at `fe8440e`.

### Summary

**No critical or high findings.** Answers never reach the browser before a round ends, the round's time is measured on the server, a player can't reach anyone else's game, every user field is encrypted, no secret was ever committed, and production dependencies have no known vulnerabilities.

The two medium findings are about the timed reveal and the image route:
- the browser gets the clear photo before the round's clock starts, so the reveal, the leaderboard and Beat the AI are honor-system (N1, accepted in the redesign, #254);
- percent-encoded image paths get past the M5 fix, which may let a script skip the CDN and read images from the database (N2, suspected; fixed since, in #352).

The 10 low findings are mostly cost controls (N7, N8), repo rules for secrets (N5, N6) and account edge cases (N4, N9, N10).

**Fixed since (Dec 3):**
- N2 (#352);
- N4 (#353);
- N5 and N12 (#356);
- N11 (#354);
- N6 in part (#356).

**Still open:**
- N1, which stays accepted;
- N3, N7 and N8 (#348), with PR #355 fixing N7 and N8;
- N6's ruleset setting (#348);
- N9 and N10 (#349).

Of the Checkpoint 2 audit's 26 findings, **24 are fixed** (M5 since, in #352), **1 is partly fixed** (M1) and **1 is accepted** (F2). See [Status of the Checkpoint 2 findings](#status-of-the-checkpoint-2-findings).

| Severity | New in this audit |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 2 |
| Low | 10 |
| Info | 10 |

### Medium

#### N1. The clear photo reaches the browser before Start round, so the timed reveal can be skipped
- **Where:** `src/game/server-game.ts:335-347` (`roundPhoto`) and `:383` (`imageSrc` is sent in every round state, `ready` included); `src/components/game/photo-preload.ts`. **Verified** (probe).
- **What happens:**
  - The effects are drawn in the browser over the full photo (#254).
  - Since #279, the photo downloads on the ready screen, so its download isn't on the clock. The clock only starts at `start`.
  - So anyone who opens the network tab can study the clear photo for as long as they like, then press Start and answer at once. A script that did this on a logged-in account scored 10,000 on every round of a daily, beat the AI on all five and took first place on the leaderboard.
  - Only the current round's photo is sent, never a later one, and the answer text itself never leaks.
- **Accepted:** #254 decided that cheating isn't a priority (agreed with our shepherd), and PR #314 names this cost. It reverses the Checkpoint 2 audit's I1. The leaderboard and Beat the AI are therefore honor-system.
- **Fix, if wanted:** send the photo's URL only in the `start` response, and start the clock when the photo is shown (capped a few seconds after `start`). Or preload encrypted bytes and send the key with `start`. The comment at `src/components/game/TimedRound.tsx:29` ("the photo isn't sent yet") is out of date.
- **Status (Dec 3):** still accepted. The `TimedRound.tsx` comment now says the photo is sent before Start round (#347).
- **Owner:** Darian. **Issue:** #347.

#### N2. Percent-encoded image paths get past the query-string check, and may skip the CDN cache
- **Where:** `src/app/img/[file]/route.ts:6`, `src/server/images.ts:35-36`. **Verified** locally; the CDN part is **suspected**.
- **What happens:**
  - The route checks the query string and the *decoded* file name. `/img/%37761….webp`, `/img/…%2ewebp`, `/img/….%77ebp` and a bare trailing `?` all return the full image, with the one-year cache headers.
  - So each image has billions of spellings. If Vercel's CDN keys its cache on the raw path, every spelling is a miss: a function call and a 100–860 KB read from Neon, with no rate limit.
  - About 20,000 such requests would use up Neon's free 5 GB of monthly transfer. Image ids aren't secret: every player gets one per round.
- **Fix:** return 404 unless the raw path is exactly `/img/<file>` (`new URL(request.url).pathname === "/img/" + file`) and `request.url` has no `?` at all. Then confirm `x-vercel-cache: HIT` on a deploy (M6).
- **Status (Dec 3): fixed** in #352 (`d0b14b4`), with tests. The route now serves only the exact `/img/<file>` URL. A `?` anywhere, or any percent-encoding in the path, is a 404 before the database is read.
  - The CDN part turned out unlikely. On production, read-only GETs of a public practice photo showed percent-encoded and trailing-`?` spellings coming from the same cache entry as the plain URL (`HIT`, same `age`). So on Vercel, N2 most likely never reached the database.
  - A bare trailing `?` never reaches the route: Next drops it first, so that spelling is served like the plain URL.
  - Production gets the route fix with its next deploy. `x-vercel-cache: HIT` on an `/img` response is still to confirm (M6).
- **Owner:** Darian. **Issue:** #347.

### Low

| # | Finding | Where | Verified? | Owner | Issue and status (Dec 3) |
|---|---|---|---|---|---|
| N3 | **Wrong guesses are free, and the cap is 50 per round**, so a script can send a word list for the day's theme the moment a round starts. 50 wrong guesses took 0.75 s locally, and a 50-word list for the theme solved all five rounds of a daily in under a second each. This still works if N1 is fixed. Fix: a minimum gap between guesses (kept in the game state), a lower cap, or a time cost per wrong guess (#254 planned one "if playtests show guess spam") | `src/game/scoring.ts:44`, `src/game/server-game.ts:291` | verified (probe) | Jacky | #348, open |
| N4 | **A stolen session can stop the owner changing the password or deleting the account.** The per-user limit (10 per 15 min) counts before the password check and is cleared only on success. So 11 wrong tries from the thief's session lock the owner out of both, and changing the password is how other sessions end. The thief can repeat it every window until the session expires (30 days). Fix: count failures per session, with a higher per-user ceiling | `src/auth/accounts.ts:367-370`, `:419` | verified (probe) | Ethan | #349, **fixed** in #353: each session has its own count (10 per 15 min), and the account's ceiling is 30, so one session can't lock the owner out |
| N5 | **The CI secret scan and the pre-push hook never scan what a merge commit itself adds** (no `-m`). A secret pasted while resolving a conflict in GitHub's web editor, where no hooks run, passes CI and the merge queue. Fix: add `-m` to the three `--log-opts`, and a merge case to `scripts/test-hooks.sh` | `.github/workflows/ci.yml:40-41,45`, `.githooks/pre-push:28` | verified (scratch repo) | Jacky | #348, **fixed** in #356: `-m` in all three scans, with hook tests for a merge |
| N6 | **CODEOWNERS isn't enforced.** The ruleset on `main` has `require_code_owner_review: false`, although `.github/CODEOWNERS` says it's on, so database and auth PRs don't need an owner's approval. The secret-scanning setup (`.gitleaks.toml`, `.gitleaksignore`, `.githooks/`, `.github/`) has no owner, and a PR's scan uses that PR's own config. Fix: turn on code-owner review in the ruleset, and add those paths to CODEOWNERS | `main` ruleset (`gh api …/rules/branches/main`), `.github/CODEOWNERS:1-2` | verified (`gh api`) | Jacky | #348, **partly fixed** in #356: CODEOWNERS now covers `.gitleaks.toml`, `.gitleaksignore`, `.githooks/` and `.github/`. The ruleset still has code-owner review off |
| N7 | **`dailyStatsAction` isn't rate-limited** (it has a `TODO(#85)`). Each call is a lookup, a decrypt and two aggregate queries; 200 calls in 1.1 s from one player all succeeded. Fix: call `checkActionLimits` first | `src/app/daily/actions.ts:23` | verified (probe) | Jacky | #348, open (fix in PR #355) |
| N8 | **Game rows are never deleted.** Without a cookie, every start makes a new anonymous owner and row, limited only by the start rate (300 an hour per address, each IPv6 /64 separately). That's about 7,000 rows (~1.2 KB each) a day per address, toward Neon's storage limit, after which writes fail. Fix: sweep untouched anonymous games after some days, with the other sweepers | `src/server/sweep.ts:43-46` | verified (code) | Jacky | #348, open (fix in PR #355) |
| N9 | **Login names are shown to logged-out visitors on `/leaderboard`, and sign-up doesn't say so.** Usernames are also login names, so the board lists real accounts to guess passwords for (the login limits still apply). #62 left this open (`LEADERBOARD_PUBLIC`). Fix: a notice at sign-up, an opt-out, or display names | `src/server/leaderboard.ts:19`, `src/components/account/AccountForm.tsx:60` | verified (code) | Ethan | #349, open |
| N10 | **Game states saved before encryption are still read as plain JSON** when `state_encrypted` is NULL, which the schema allows. So someone with database write access but no key could plant a game state without failing GCM's check (probe, on our own game). They could already edit the plain `total` and `game_rounds` columns. Fix: once `db:encrypt-games` has run on every tier, drop the column and the fallback, as `schema.ts:314-319` plans | `src/db/games.ts:137-140`, `src/db/schema.ts:367` | verified (probe) | Ethan | #349 (related: #165), open |
| N11 | **`"use cache"` functions can be called directly as Server Actions, with any argument.** Called with a future date, the credits one returned the photo credits (source and Commons link) of every scheduled daily; the daily-intro one returns any future day's theme, and the leaderboard one any day's top 10. Not reachable today: their ids are salted per build and appear in no page, payload or client chunk (checked). Fix: inside each cached function, refuse a date after today (`dailyDateAt(new Date())`) | `src/server/credits.ts:21-25`, `src/server/daily.ts:41`, `src/server/leaderboard.ts:59` | verified (probe) | Joseph | #350, **fixed** in #354: each cached function refuses a date after today, without reading the database |
| N12 | **A symlinked `content` folder isn't git-ignored.** `/content/`, with its trailing slash, only matches a real folder, and TECHNICAL.md suggests a symlink. `git add -A` would commit the link: its target path, not the answers. `.vercelignore` has the same pattern (suspected). Fix: `/content` and `content`, without the slash | `.gitignore:32`, `.vercelignore:23` | verified (scratch clone) | Jacky | #348, **fixed** in #356: `/content` and `content`, without the slash |

### Info (no issue needed)

- **N13.** A daily game stays playable after its day: `act` and `/play?game=<id>` don't check `dailyDate` (`src/game/server-game.ts:593-634`). A player could start day D, read D's photo credits on `/credits` the next day, then finish it. It counts for their streak and the "you beat X%" stats, but not for any board that's still shown.
- **N14.** The cached `/daily` intro, leaderboard and credits run after `connection()`. Next's docs say request-time entries in the default in-memory cache "typically don't persist" on serverless (`use-cache.md` in `node_modules/next/dist/docs/`). If so, M8's protection is weaker on Vercel than locally (suspected). Neon's query counts would tell.
- **N15.** The sweep returns every deleted key just to count them (`DELETE … RETURNING`, `src/db/accounts.ts:160,194`). After a day of abuse that's megabytes of Neon transfer. Counting in SQL avoids it.
- **N16.** Errors the app doesn't catch are logged by Next with the full SQL and its parameters (probe). Where the app catches them, `errorSummary` drops the values (I4).
- **N17.** The `zo_device` cookie survives logout and lasts 365 days (`src/auth/session.ts:31`). That's by design: it's #151's defence against lockouts. On a shared computer, the next person inherits that browser's login budget for the account.
- **N18.** gitleaks misses a Vercel token passed as `--token <value>`, and a bare base64 key with no key-like name near it. It caught 18 of 21 fake secret shapes, including every named form of our three keys. None of the missed shapes is in the tree.
- **N19.** The image picker (local scripts, never the app) checks a download's size only after reading it when there's no `Content-Length`, has no timeout, and doesn't check that download URLs are https on the expected host (`src/images/http.ts:164`). The worst case is a local script running out of memory or hanging.
- **N20.** `.vercelignore` doesn't list `test-results/` or `playwright-report/`. A CLI deploy after a smoke-test run would upload them, and `playwright.smoke.config.ts:12-14` notes that the bypass header lands in `test-results/`.
- **N21.** The answer-leak check's error message quotes the answer (`src/game/packs.ts:269`), and `db:seed` and the picker's export print it. Pasted into an issue, that's the risk L12 fixed.
- **N22.** Docs that don't match the code, for the people who write them:
  - `SECRETS.md` on `main` leaves out `CRON_SECRET` and that the master key also encrypts game states, and points to a `README.txt`. Corrected in #344 (merged).
  - `ENCRYPTION.md:25` says that off Vercel, `Secure` is set only on HTTPS. The code also sets it when the header is missing, which is safer.
  - `TECHNICAL.md:135,195` give Neon's free storage as 0.5 GB; Neon's plans page now says 1 GB per project, as `COST-CONTROLS.md` does. `TECHNICAL.md:241` says the seed still prints query parameters, which #110 fixed.
  - The `TimedRound.tsx` comment in N1 (corrected, #347).

### Status of the Checkpoint 2 findings

| # | Finding (Checkpoint 2) | Status now |
|---|---|---|
| M1 | One address could lock any account out | **Partly fixed** (#151). A browser that has logged in before still gets in, with its device token, after 11 bad logins from elsewhere. A browser that never has can still be locked out: one address can keep about two accounts locked per window (probe) |
| M2 | Expired rows never deleted; a long username gave a 500 | **Fixed** (#154). A daily cron (04:17 UTC, `vercel.json`) deletes expired sessions and rate-limit rows. It only runs if `CRON_SECRET` is set in production; the route refuses every call otherwise |
| M3 | Typed usernames stored in plain text | **Fixed** (#129). Every login, sign-up and account key is an HMAC (database scan) |
| M4 | Game state and game creation unbounded | **Fixed** (#85, #209): 50 wrong guesses per round, 10 unfinished games per pack, and start and action limits per player and per address (probe). Free wrong guesses are now N3 |
| M5 | Query strings skip the image cache | **Fixed** (#83, #352). Any query string and any percent-encoded spelling is a 404 without a database read (N2) |
| M6 | The CDN may not cache images | **Fixed** in code (#83): `CDN-Cache-Control` is sent (probe). `x-vercel-cache: HIT` on an `/img` response is still to confirm on a deploy |
| M7 | No security headers | **Fixed** (#137). CSP, HSTS, `X-Frame-Options`, nosniff and Referrer-Policy on pages, static files, `/img`, 404s, action responses and the cron route, locally and on production (checked Dec 2); no `X-Powered-By` |
| M8 | `/daily` ran uncached queries | **Fixed** in code (cached per date); may not hold on Vercel (N14) |
| M9 | User data not encrypted | **Fixed** (#84, #129, #138). Usernames and game states use AES-GCM with a key per record and field. No username, email or password in plain text in any table (database scan). Leftover: N10 |
| M10 | gitleaks missed a bare Neon password | **Fixed** (#123). `scripts/test-hooks.sh` passes 28/28 in a fresh clone, `npg_` cases included |
| L1 | IPv6 counted per address | **Fixed** (#150, #167). Login and game limits count per /64 (probe: six spellings of one address shared one counter) |
| L2 | `x-forwarded-for` trusted | **Fixed** on Vercel (prefers `x-vercel-forwarded-for`); still trusted on other hosts |
| L3 | Database errors logged parameters | **Fixed** (`errorSummary`). No username or password in the server log after about 250 account probes |
| L4 | Unlimited sessions per user | **Fixed** (#156). 10 per user; the oldest ends (probe) |
| L5 | Actions from a stale tab | **Fixed** (#127). A stale revision is a `conflict`; a malformed one is `invalid` (probe) |
| L6 | Owner cookie's `Secure` followed the request | **Fixed** (#125). Always `Secure` on Vercel |
| L7 | Image height uncapped | **Fixed.** Levels are capped at 1600×1600 and 1 MiB |
| L8 | Preview script wrote inside the repo | **Fixed** (probe) |
| L9 | Any image format, decoded per level | **Fixed.** JPEG, PNG, WebP and HEIF only, a 50 MP limit, one level at a time (probe: an SVG is refused) |
| L10 | gitleaks hooks opt-in | **Fixed** (#88, #201). `npm ci` turns the hooks on in a fresh clone. Web edits still rely on CI alone (see N5) |
| L11 | Answer-leak check missed plurals and initials | **Fixed** (#109, probe) |
| L12 | Seed printed query parameters | **Fixed** (#110, probe) |
| L13 | CI actions pinned to tags | **Fixed** (#122). Pinned to SHAs that match their tags; `persist-credentials: false`; read-only permissions |
| L14 | TECHNICAL.md out of date | **Fixed** (#124); some new drift (N22) |
| F1 | Session cookie's `Secure` followed the request | **Fixed** (#155) |
| F2 | CSP allows inline scripts | **Accepted** (#152). Hashes can't cover Next's per-request inline scripts, and nonces would turn off prerendering. The only `dangerouslySetInnerHTML` is a fixed script (`src/app/layout.tsx:56`), so nothing can be injected today |

Info notes and open issues:
- **I1** (only the reached level was sent): reversed by design; see N1.
- **I2** (old image ids keep working for a year): still true, and documented in TECHNICAL.md.
- **I3** (storage): about 465 KB of images per puzzle (35 MB for 78), so about 2.3 MB for each new daily. That's over a year of dailies at Neon's free 1 GB.
- **I4** (logged parameters): fixed wherever the app catches errors; see N16.
- **F3** (a content image path can point anywhere): unchanged (`scripts/seed-images.ts:60-73`). The content is the team's, and sharp refuses anything that isn't an image.
- **F4** (credit links not limited to `https:`): partly fixed. `/credits` links only `https:`, but the round's credit link (`TimedRound.tsx:844`) and `parsePuzzles` (`src/game/puzzles.ts:153`) accept any scheme. React 19 blocks `javascript:` links.
- **F5** (CSP and Vercel's preview toolbar): unchanged, previews only (suspected).
- **#165** (bind the game's revision into the state encryption): still open. The associated data has no revision, so someone with database write access could put back an older ciphertext of the same game and it would still decrypt.

### Checked and found sound

- **Answers stay on the server.** We searched for all 75 private answers and accepted alternates in every page's HTML, `/daily` mid-round, the start and guess action responses, and every client JavaScript chunk: none. Alternates are never sent; the answer and the photo credit arrive only once the round is over. All 390 served images carry no EXIF, XMP or ICC data.
- **Time and score are the server's.** The clock starts when the server handles `start`. A script that waited 3 s was scored 2.5 s (less the 0.5 s grace); going offline doesn't help, and a second `start` doesn't reset the clock. No action takes a score, a time or a Beat the AI result (extra fields are dropped), and the leaderboard counts from `game_rounds`.
- **One daily per player per day.** A second start resumes the same game, even with an extra anonymous cookie. Other days give `day-over`. Anonymous games never reach the board. A new account gets a new entry (known; sign-up is limited to 5 an hour per address).
- **Access control.** Another player's game, no cookie, forged cookies and malformed or SQL-like ids all look like "not found".
- **Input validation and concurrency.** Malformed actions, non-string guesses, guesses over 200 characters and `__proto__` payloads are `invalid`. 20 parallel guesses on one revision gave 1 success and 19 conflicts; 10 parallel daily starts made one game.
- **Accounts.**
  - argon2id passwords.
  - Unknown usernames and wrong passwords get the same message, and take the same time (48.0 vs 48.2 ms median). Sign-up's "taken" is the only way to learn a username exists, and it's limited to 5 an hour per address.
  - Changing the password and deleting the account both need the current password. A password change ends every session and revokes device tokens; deleting removes the sessions and games.
  - Every login issues a new token, and a planted cookie never becomes a session (no fixation).
  - 20 tricky `next` values after login all stayed on the site.
- **Encryption.** A key per (record, field) from HKDF, a fresh 96-bit nonce on every write, and associated data that binds the version, field and id. A ciphertext moved to another user, field or game fails to decrypt, and so do tampered tags. A username that fails to decrypt logs the user out.
- **CSRF.** Every account action refuses a cross-origin or `null` `Origin`. Cookies are `HttpOnly` and `SameSite=Lax`.
- **Caching.** The prerendered shells hold no user data, no cached scope reads cookies or headers, and private pages and RSC responses are `private, no-store`. Production errors reach the browser only as a digest.
- **Cron.** GET only, a constant-time check of the secret, and a 401 for a missing, wrong, lowercase-`bearer` or query-string secret and when no secret is set; `no-store`, and the body is only two counts.
- **Images.** Bad names, uppercase ids, `.png`, `%00` and `..%2f` get a 404 without a database read; POST is 405; `Cross-Origin-Resource-Policy: same-origin`.
- **Share card, redirects and SQL.** The share card is drawn with canvas text and holds no photo or answer. `safeNextPath` holds against `//`, `\`, whitespace and dot segments. The only `sql.raw` takes schema column names, not input.
- **Secrets and history.**
  - gitleaks found 0 leaks over every commit on 158 branches and every PR ref (680 commits, merge commits included), and `.gitleaksignore` is empty.
  - Never committed: a `.env` file (other than `.env.example`), anything under `content/`, or a private puzzle file. The 7 images in history (3 practice photos, the brand art, 3 README screenshots of practice) have no GPS data.
  - No content puzzle id, pack id or image name appears in any public commit.
  - `.env.local` and `content/` are git-ignored, and the content repo is private. There are no `NEXT_PUBLIC_` variables, and no secret names in client chunks.
- **Scripts.** A production database URL only ever comes from a hidden prompt, TLS is required except on loopback, and failed queries print without their parameters (L12).
- **Image picker.** Files get random ids, never names from remote metadata. The review server binds `127.0.0.1` and checks the `Host` and, on writes, the `Origin`. Remote text is shown as text, credit links must be https, and the CLIP model is pinned to one revision.
- **CI.** `pull_request` only (no `pull_request_target`), no secrets, actions pinned to SHAs, and the gitleaks download's SHA-256 is pinned.
- **Dependencies.**
  - `npm audit --omit=dev`: 0.
  - The full `npm audit` finds 12, all in dev dependencies: the same 11 moderate as before, and 1 critical in `cross-spawn` 7.0.6 (GHSA-ghv9-86vm-4v8m, injection through Windows batch files). eslint is its only user and calls it with fixed arguments, so it isn't reachable; `npm audit fix` updates it.
  - `tools/clip`: 0.

### Course requirements this audit touches

- **Encryption** of user data beyond Neon at rest: done for every user field (M9). Leftovers: N10 and #165. `ENCRYPTION.md` is written by a person.
- **Cost controls:** every handler that writes or costs per call is rate-limited per player and per address, except `dailyStatsAction` (N7). Expired sessions and rate-limit rows are swept daily (M2), but game rows aren't (N8). The image route's gap (N2) is fixed (#352). `COST-CONTROLS.md` is written by a person.
- **Secret stewardship:** hooks on by default (L10), a CI scan, and rules for Neon passwords and our keys. Gaps: N6's ruleset setting and N18. N5 is fixed (#356). `SECRETS.md` is written by a person.
- **Encryption in transit:** TLS to the database is enforced, and every response sends HSTS.
- **Fair play:** the timed reveal is honor-system by decision (N1, #254); N3 is the scripted version.

## Checkpoint 2 audit (2026-11-16 to 18)

The first audit (#95) and its follow-up, kept as written on Nov 18. For where each finding stands now, see [Status of the Checkpoint 2 findings](#status-of-the-checkpoint-2-findings).

**First audit:** 2026-11-16, evening (PST), read-only. **Re-checked:** 2026-11-17, about 1 am (PST), on `main` at `a3a2208`, after most of the audited PRs had merged. **Status update:** 2026-11-18, from the issues and PRs only (no new audit); see [Status now](#status-now-2026-11-18). The statuses under each finding are as of the re-check.

| Code | Audited at | At the re-check |
|---|---|---|
| `main` (including #99, #102) | `04c845e` | `a3a2208` |
| Server-side games, PR #77 | `8a67086` | merged unchanged (`cf229f0`) |
| Per-level images, PR #83 | `aefd106` | audit fixes added (`1bc32f0`), merged (`ad485c3`) |
| Accounts, PR #103 | `c6c8991` | audit fixes added (`f2bbcab`, `a84d3ad`), merged (`2b6236c`) |
| Daily challenge part 1, PR #100 | `167bec1` | audit fixes added (`e01be62`), still in review (`8e638ce`) |

**Method.** Four independent reviews, one per area: accounts; server-side games; per-level images; `main` with the daily intro, secrets, CI and dependencies. Each read the changed code in full and probed it in a throwaway copy: a production build (`next build` and `next start`) against a local Postgres or PGlite with the real migrations, Server Actions called over raw HTTP like an attacker's script, gitleaks run on fake secrets, and `npm audit`. **Verified** means confirmed in the code or by a probe; **suspected** means it depends on something we couldn't check offline (mostly Vercel's edge). The main findings were then re-checked in the code. **Locations** (`file:line`) are from the audited commits in the table above; on `main` the code has moved since (for example, login is now around `src/auth/accounts.ts:140-153`).

**Re-check.** For each PR, the code that changed between the audited commit and the merge was checked against its findings (the **Status** of each finding below). A fifth review then audited the security-relevant code that merged after the first audit: per-level images in the game (#126), the stale-tab check (#127), the security headers (#137) and #103's final commits. Its findings are under [Follow-up audit](#follow-up-audit-code-merged-after-the-first-audit).

### Status now (2026-11-18)

Every PR that was still open at the re-check has merged: #100, #104, #123, #124, #125, #129 and #138. The partly fixed findings were finished in #159, #160, #161 and #163. Of the first audit's 24 findings, **19 are fixed on `main`**, **2 are partly fixed** and **3 are still open**. Of the follow-up's 2, **1 is fixed** and **1 is open**.

| Status | Findings |
|---|---|
| Fixed on `main` | M2 (#154, PR #159), M3 (PR #129), M4 (#85, PR #104), M5, M6, M7, M8 (PR #100), M9 (#84, PRs #129 and #138), M10 (#106, PR #123), L2, L3, L4 (#156, PR #160), L5, L6 (#108, PR #125), L7, L8, L9, L13, L14 (PR #124), F1 (#155, PR #163) |
| Partly fixed | M1: the address limit is checked first, but one address can still lock an account (#151). L1: login and sign-up limits count IPv6 per /64 (#150, PR #161), but the game's rate limits still count each address (#167) |
| Still open | L10 (#88), L11 (#109), L12 (#110), F2 (#152) |

One `security` issue was filed after the audit, from the review of #138: #165 (bind the game's revision into the state encryption, low).

### Summary

No critical or high findings. Answers don't reach the browser while a round is playing, a player can't reach anyone else's game, passwords and session tokens are handled well, there's no SQL injection, no secret was ever committed, and production dependencies have no known vulnerabilities.

Of the first audit's 24 findings, **10 are fixed on `main`**, **4 are partly fixed**, **6 have an open PR**, and **4 are filed and still open**. The main gaps left are **cost and abuse controls** (rate limits and caps, #85, PR #104; expired rows are never deleted, #154), **app-level encryption of user data** (#84, PRs #129 and #138), and the account lockout that's still possible from a single address (M1, #151). The follow-up audit found 2 more low findings and 3 info notes.

| Status at the re-check | Findings |
|---|---|
| Fixed on `main` | M5, M6, M7, L2, L3, L5, L7, L8, L9, L13 |
| Partly fixed on `main` | M1 (rest: #151), M2 (rest: #154), M3 (rest: #129), L4 (rest: #156) |
| Fixed in an open PR | M4 (#104), M8 (#100), M9 (#129, #138), M10 (#123), L6 (#125), L14 (#124) |
| Filed, still open | L1 (#150), L10 (#88), L11 (#109), L12 (#110) |

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 10 |
| Low | 14, plus 2 from the follow-up |
| Info | 4, plus 3 from the follow-up |

### Medium

#### M1. Anyone can lock any account out, even from an IP that is already blocked
- **Where:** `src/auth/accounts.ts:116-119` (#103). **Verified** (probe).
- **What happens:** login bumps the per-username counter before the per-IP check, and both block before the password is checked. Eleven bad logins on a username in 15 minutes make the owner's *correct* password return "rate-limited", and the attacker's own IP being over its limit doesn't stop it. Usernames will be public on leaderboards.
- **Fix:** check the IP limit first and return before touching the username counter; count only failed attempts per username; consider a delay rather than a hard block.
- **Owner:** Ethan. **Status:** **partly fixed** in #103 (`f2bbcab`): the address limit is checked first, so a client that's over its own limit no longer adds to the username's count, and usernames that break the rules are refused before the database. But the per-username limit (10) is lower than the per-address limit (30), and both run before the password check, so **a single address can still send 11 bad logins and lock anyone out**, right password included, and keep about two accounts locked at once (more with IPv6, L1). Still medium: #151.

#### M2. Login rate-limit rows grow without limit, and a very long username causes a 500
- **Where:** `src/auth/accounts.ts:100,116`, `src/db/accounts.ts:75-98`, `drizzle/0003_rate_limits.sql` on `main` (#103). **Verified** (probe).
- **What happens:** login never length-checks the username and stores it in a `rate_limits` key, even when the IP is blocked. Nothing calls `deleteExpiredRateLimits` or `deleteExpiredSessions`. One client can insert endless ~2.5 KB rows toward Neon's free 0.5 GB. A 4,000-character username exceeds the btree index limit and throws an unhandled error.
- **Fix:** reject usernames that fail the username rules before any database call; run both sweepers on a schedule (e.g. a Vercel cron).
- **Owner:** Ethan. **Status:** **partly fixed** in #103: usernames that break the rules are refused before the database, so long keys and the 500 are gone. But expired rows are never deleted: neither `deleteExpiredRateLimits` nor `deleteExpiredSessions` runs on a schedule, there's no cron in `vercel.json`, and #104 says so too. #154.

#### M3. What people type as a login username is stored in plain text, including emails and passwords
- **Where:** `src/auth/accounts.ts:52` (#103). **Verified** (probe: the table held `login:user:alice@stanford.edu` and `login:user:mysecretpassw0rd!`).
- **What happens:** people often type an email, or their password, into the username box. Those values stay in `rate_limits` indefinitely (see M2). That contradicts TECHNICAL.md's "no email is stored" and the course rule that user data is stored encrypted.
- **Fix:** key the row on an HMAC or SHA-256 of the normalized username, as IPs already are; reject invalid usernames before storing anything.
- **Owner:** Ethan. **Status:** **partly fixed** on `main`: the key is now a plain SHA-256 of the normalized username, like the IP keys (`sha256Hex`, `src/auth/accounts.ts:71,76`). A plain hash can be reversed by guessing when the input is short or structured: an IPv4 address, or a password typed into the username box that happens to pass the username rules. The keyed HMAC is in #129. See M9.

#### M4. Game state and game creation are unbounded
- **Where:** `src/game/server-game.ts:347`, `src/game/round.ts:131-136`, `src/server/games.ts:58-66` (#77). **Verified** (probe).
- **What happens:** every wrong guess appends an event, and every save rewrites and re-scores the whole state, so a script spamming wrong guesses makes the row and the work per request grow without limit (1,000 guesses: 52 KB of state, 11 s). Separately, `startGameAction` without a cookie creates a new owner and a new `games` row on every call (300 calls: 310 rows). Once a round's points reach the minimum, extra wrong guesses cost nothing, which for daily packs becomes a free answer-guessing loop.
- **Fix:** cap wrong guesses per round (or events per game); limit game starts per owner and per IP.
- **Owner:** Jacky. **Issue:** #85 (the specifics are there), PR #104 open.

#### M5. Image URLs with a query string skip the cache and read the full image from the database every time
- **Where:** `src/app/img/[file]/route.ts:5-8`, `src/server/images.ts:29-47` (#83). **Verified** in code; the CDN behavior is **suspected** (from Vercel's docs).
- **What happens:** the handler ignores the request URL, so `/img/<id>.webp?n=1`, `?n=2`, … are all valid. If the CDN keys on the query string, each request runs the function and reads 100–250 KB from Neon, with no rate limit, which would use up Neon's free monthly transfer after roughly 10–20 thousand requests. Misses on random valid-looking ids also hit the database every time.
- **Fix:** return 404 without a database read when the URL has a query string; put `/img` under #85's rate limits and in #86's cost doc.
- **Owner:** Darian. **Status:** fixed in #83 (`1bc32f0`): any query string is a 404 without a database read, merged with #83. (related: #85, #86)

#### M6. The CDN may not cache images at all
- **Where:** `src/server/images.ts:39` (#83). **Suspected.**
- **What happens:** the route sends `Cache-Control: public, max-age=31536000, immutable` with no `s-maxage` or `CDN-Cache-Control`. As far as we know from Vercel's docs, its CDN only caches on those, so every new browser would hit the function and Neon, and TECHNICAL.md's "most loads never reach the database" would be false.
- **Fix:** add `CDN-Cache-Control: max-age=31536000` (or `s-maxage`), then check for `x-vercel-cache: HIT` on a preview deploy.
- **Owner:** Darian. **Status:** fixed in #83 (`1bc32f0`): `CDN-Cache-Control` added, merged with #83. Still to confirm on a preview deploy (`x-vercel-cache: HIT`).

#### M7. No security headers
- **Where:** `next.config.ts` (`main`): no `headers()`, no `proxy.ts`; `vercel.json` only sets the framework. **Verified** (`curl -I` on a production build).
- **What happens:** any site can frame the app (clickjacking), which matters once the login and sign-up forms land (#103). With no Content-Security-Policy, any future XSS runs unrestricted. `X-Powered-By: Next.js` is sent.
- **Fix:** add `headers()` in `next.config.ts` with a CSP (at least `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and HSTS; set `poweredByHeader: false`.
- **Owner:** Ethan. **Status:** fixed: #105, PR #137 (merged). See the follow-up audit for the policy's one gap (#152).

#### M8. `/daily` runs three uncached database queries on every request
- **Where:** `src/app/daily/page.tsx:30`, `src/db/daily.ts:31-32` (#100). **Verified.**
- **What happens:** the intro is the same for everyone until the next reset, but every anonymous request runs the schedule, pack and puzzle-order queries. A script loading `/daily` in a loop runs up Neon compute and Vercel invocations.
- **Fix:** cache the intro per date (e.g. `"use cache"` with a lifetime that ends at the reset), and rate-limit.
- **Owner:** Joseph. **Status:** fixed in #100 (`e01be62`): the intro is cached for a few minutes, and a scheduled pack with no puzzles is an error rather than an empty day. #100 isn't merged yet. (related: #85, #86)

#### M9. User data isn't encrypted beyond Neon's at-rest encryption
- **Where:** `TECHNICAL.md:157` says so on purpose; `users.username` and `games.state` (which holds players' guesses) are plain columns in `src/db/schema.ts`, and `rate_limits.key` is only a plain SHA-256 (M3). **Verified.**
- **What happens:** this misses the Checkpoint 2 requirement that information from users is stored encrypted, beyond Neon's built-in encryption. M3 adds to what needs covering.
- **Fix:** decide on per-field (or per-user) encryption, e.g. AES-GCM with a key per environment held in Vercel, then document it in `ENCRYPTION.md` (written by a person).
- **Owner:** Ethan. **Issue:** #84, in two open PRs: #129 (usernames and keyed lookups, including `rate_limits.key`, M3) and #138 (game states; stacked on #129, closes #84).

#### M10. gitleaks misses a bare Neon password
- **Where:** `.gitleaks.toml:7-25` (`main`). **Verified** (gitleaks 8.30.1 on fake values).
- **What happens:** the rules catch a full connection URL and `PGPASSWORD`, but not a Neon password (`npg_…`) on its own, e.g. a JSON `"password"` field, a `const pw = "npg_…"` or a URL with the password outside it. The hooks and the CI scan would both let it into the public repo.
- **Fix:** add a rule like `\bnpg_[A-Za-z0-9]{8,}\b` (keyword `npg_`) and a fake-value case in `scripts/test-hooks.sh`.
- **Owner:** Jacky. **Issue:** #106, PR #123 open. (related: #87, #88)

### Low

| # | Finding | Where | Verified? | Owner | Status at the re-check |
|---|---|---|---|---|---|
| L1 | Per-IP login and sign-up limits treat every IPv6 address separately, so rotating within a /64 gets around them | `src/auth/accounts.ts:51`, `src/auth/session.ts:88-92` (#103) | verified in code | Ethan | open: #150 |
| L2 | `x-forwarded-for` is trusted as-is. Safe behind Vercel's edge; spoofable on any other host. Prefer `x-vercel-forwarded-for` | `src/auth/session.ts:88-92` (#103) | suspected | Ethan | fixed in #103 (prefers `x-vercel-forwarded-for`) |
| L3 | Database errors log query parameters, including a username and password hash on a failed `insertUser` | `src/auth/session.ts:43`, account actions (#103) | verified (probe) | Ethan | fixed in #103 (errors are logged by type and code only) |
| L4 | Logging in while logged in leaves the old session valid for 30 days; no limit on sessions per user | `src/auth/accounts.ts:127-128`, `src/app/account/actions.ts:16` (#103) | verified in code | Ethan | partly fixed in #103: logging in again ends that browser's previous session; there's still no limit on sessions per user: #156 |
| L5 | An action from a stale tab is applied to a round that tab never saw; `conflict` only fires on overlapping requests. Send the revision with each action | `src/app/play/actions.ts:23`, `src/game/server-game.ts:326-352` (#77) | verified in code | Jacky | fixed: #107, PR #127 |
| L6 | The owner cookie's `Secure` flag follows the request's `X-Forwarded-Proto`, so any unknown value means no Secure. Force Secure on Vercel; consider a `__Host-` name | `src/server/owner.ts:48-51,84-85` (#77) | verified | Jacky | #108, PR #125 open (owner cookie only; the session cookie is F1, #155) |
| L7 | Image height isn't capped: a 1200×12000 original gave a 9.3 MB level, likely over Vercel's 4.5 MB response limit. Cap pixels and add a size CHECK | `src/game/levels.ts:69-74`, `drizzle/0002_image_files.sql` (#83) | verified (probe) | Darian | fixed in #83 (`1bc32f0`) |
| L8 | The preview script writes inside the repo when the folder name starts with `..` (same bug fixed in the seed script) | `scripts/preview-levels.ts:58-59` (#83) | verified (probe) | Darian | fixed in #83 (`1bc32f0`) |
| L9 | `cutLevels` accepts any format sharp reads (SVG too) and decodes the original once per level at the same time. Allow only JPEG/PNG/WebP/HEIF, set `limitInputPixels`, cut levels one at a time | `src/images/cut.ts:34-61` (#83) | verified | Darian | fixed in #83 (`1bc32f0`) |
| L10 | gitleaks hooks are opt-in per checkout; a fresh clone or a GitHub web edit commits unscanned, with CI as the only backstop | `scripts/install-gitleaks.sh:89` (`main`) | verified | everyone | #88 |
| L11 | The answer-leak check misses plurals of short answers and initials: "Cat" in `cats.jpg`, "Fox" in `foxes-01.jpg`, "Mouse" in `mice.jpg`, "Golden Gate Bridge" in `GGB.jpg` | `src/game/packs.ts:181-198` (`main`) | verified (probe) | Joseph | #109 |
| L12 | When a query fails, the seed script prints drizzle's full error, including every parameter, so private daily answers can end up pasted into a public issue | `scripts/seed.ts:139-145` (`main`) | verified | Joseph | #110 |
| L13 | CI actions are pinned to tags, not commit SHAs, and `checkout` keeps its token while `npm ci` runs install scripts (the token is read-only and no secrets are used) | `.github/workflows/ci.yml` (`main`) | verified | Jacky | fixed: #111, PR #122 |
| L14 | TECHNICAL.md is out of date in places: §3 says nothing is stored yet, §5 says the reset time is undecided, and the TLS line overstates what the seed script checks | `TECHNICAL.md` (`main`, #100) | verified | Jacky (with Joseph) | #60, PR #124 open |

### Info (no issue needed, or already planned)

- **I1.** While a round is playing, the browser still gets the full image (`imageSrc: puzzle.imageUrl`), so the reveal levels can be bypassed. Fine for practice; must be fixed before daily, Stanford or lobby packs. **Done:** #57, PR #126 (merged), sends only the level reached; the follow-up audit checked it.
- **I2.** Old image ids keep working for up to a year after a re-cut, because they're cached as `immutable`. The only way to take an image back is a Vercel cache purge; document it.
- **I3.** Daily content at about 1.7 MB a day fills Neon's free 0.5 GB in about 10 months. Belongs in `COST-CONTROLS.md` (#86).
- **I4.** Failed queries log their parameters on the server (an owner hash, a player's last guess, an image id). No answers, tokens or connection strings. PR #124 (#60) logs errors without their values.

### Follow-up audit (code merged after the first audit)

Audited `main` at `a3a2208`: #126 (`df0fe92`), #127 (`44c47a9`), #137 (`2654e24`) and #103's final commits (`f2bbcab`, `a84d3ad`); the UI-only #70, #120 and #128 were skimmed. A production build was run with `next start`. **No critical, high or medium findings.**

| # | Finding | Where | Verified? | Owner | Issue |
|---|---|---|---|---|---|
| F1 (low) | The account session cookie's `Secure` flag also follows `X-Forwarded-Proto` (since #103 `f2bbcab`), the same weakness as L6; PR #125 fixes only the owner cookie. Putting the Vercel rule inside `isHttpsRequest` covers both | `src/auth/session.ts:101-108`, `src/server/https.ts:11-14` | verified | Jacky, Ethan | #155 (#108 covers only the owner cookie) |
| F2 (low) | Production's CSP allows inline scripts (`script-src 'self' 'unsafe-inline'`), Next's policy without nonces, so it doesn't stop an injected script. No injection point exists today | `src/server/security-headers.ts` (#137) | verified | Ethan | #152 |

- **F3 (info).** A content puzzle's image path can point anywhere the person running the seed can read (`scripts/seed-images.ts:60-73`). The content is written by the team, sharp rejects anything that isn't an image, and a private photo inside the repo that isn't git-ignored still stops the seed. Optionally refuse paths that leave the content folder.
- **F4 (info).** Photo-credit links aren't limited to `https:` (`PracticeGame.tsx:267-268`, `puzzles.ts:118`). React 19 blocks `javascript:` links and the content is the team's; optionally require `https:` in `parsePuzzles`.
- **F5 (info, suspected).** The CSP will probably block Vercel's preview toolbar (`vercel.live`). Console noise on previews only.

**Checked and sound in the follow-up:**
- Only the level reached is sent (`roundImage`), and only the current puzzle's levels are looked up; a private puzzle that isn't cut is refused, never sent whole.
- The `/puzzles/` fallback can't be abused: that folder is public, a content puzzle pointing into it fails the seed's committable check, and content can't reuse a practice puzzle's id.
- The stale-tab check (#127) can't be skipped: a missing revision is `invalid`, a mismatch is `conflict` before anything is applied, and the owner check comes first.
- Security headers (#137) are on every response, including 404s, `/img`, static files and Server Action responses; no `'unsafe-eval'` in production; `frame-ancestors 'none'`, HSTS and no `X-Powered-By`.
- #103's fixes: the address limit is checked first; the username key is hashed; logging in again deletes the old session; session errors are logged by type and code only.

### Checked and found sound

- **Answers stay on the server** (#77): no answer or accepted answer in any Server Action response, the page HTML, the RSC payload or the JavaScript bundle while a round is playing. Accepted alternates are never sent. `/play` is `private, no-store`.
- **Access control** (#77): someone else's game, no cookie, or a malformed id all look like "not found". The owner only ever comes from the cookie. Game ids are random UUIDs.
- **Input validation** (#77): `parseGameAction` rejects non-objects, a non-string guess and guesses over 200 characters, drops unknown fields, and isn't fooled by `__proto__` payloads. Scores are recomputed on the server; no action takes a score.
- **Concurrency** (#77): 20 simultaneous actions gave 1 success and 19 conflicts, with nothing applied twice.
- **CSRF:** Server Actions reject a cross-origin `Origin`; cookies are `SameSite=Lax`; logout is a POST form.
- **Passwords and sessions** (#103): argon2id with a random salt and timing-safe comparison; an unknown username still runs a hash, so timing doesn't reveal accounts; 32-byte session tokens stored only as SHA-256; `HttpOnly` and `SameSite=Lax` cookies (`Secure` follows the request's protocol, not always on: F1, #155); a new token on every login; logout deletes the session on the server; huge passwords are capped.
- **Usernames** (#103): 3–20 ASCII letters, digits, `_` and `-` after NFKC, so they can't be emails or lookalike characters; unique regardless of case.
- **SQL:** every value is a bound parameter. The only `sql.raw` (`src/db/content.ts:56-59`) takes schema column names, not input.
- **TLS** (`main`, #77): every connection requires TLS except loopback. Fuzzed with about 20 tricky URLs (`host=` overrides, encoded hosts, multiple hosts); no remote host was ever exempted.
- **Images** (#83): the file name is strictly validated (path traversal and odd names get a 404 without a database read); ids are 128 random bits; no listing endpoint; 404s aren't cached; `nosniff` is set; EXIF, GPS, XMP and ICC metadata are stripped from every level (tested with a planted answer); `sharp` never reaches the app.
- **Daily intro** (#100): sends only the date, title, theme and image count; the full pack stays on the server.
- **Secrets and history:** gitleaks over all 114 commits found nothing; no `.env` or `content/` file was ever committed; the committed practice images have no GPS; `.env*` and `content/` are ignored by git and Vercel; CI uses read-only permissions, `pull_request` (not `pull_request_target`) and no secrets.
- **Dependencies:** `npm audit --omit=dev` found 0 vulnerabilities; the full audit found 11 moderate, all in dev dependencies, and none high or critical.

### Course requirements this audit touches

- **Encryption** of user data beyond Neon at rest: not on `main` yet (M9; #84, PRs #129 for usernames and keyed lookups and #138 for game states). M3 is only partly fixed (login keys are a plain SHA-256 until #129). `ENCRYPTION.md` is written by a person.
- **Cost controls:** rate limits and caps are in PR #104 (#85), including game creation and wrong guesses (M4); expired login rows and sessions are never deleted (M2, #154). Image requests with a query string no longer reach the database (M5, merged), and `/daily` is cached (M8, in #100). `COST-CONTROLS.md` is written by a person (#86).
- **Secret stewardship:** hooks and CI scanning work, with two gaps (M10, PR #123; L10, #88). `SECRETS.md` is written by a person (#87).
- **Encryption in transit:** TLS to the database is enforced, and the app now sends HSTS (#137). Nothing is sent between users yet (lobbies, #67).
