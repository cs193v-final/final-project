## 1. Services the app uses

- We do not use any paid AI API.
- We currently only use the following services:
  1. Vercel (hobby plan)
  2. Neon Postgres (free plan)
  3. Github
  4. CLIP: runs offline on our own laptops so there are no API costs
  5. Openverse

## 2. Cost and Limits

Vercel (Hobby Plan)

- We use this to host our server files, run our functions, and run our daily cron jobs
- Hobby plan costs nothing and never bills you
- The limits that matter for us are 1M function invocations a month, 4 hours of active CPU a month, and a limited fast data transfer (100 GB). However, if you go past a limit it turns off that feature until the 30 day window resets
- A pause means that the site stops working for players and graders hence we risk downtime and not a bill

Neon Postgres (Free plan, 3 projects)

- Neon is a hosted postgres database where the app stores everything that has to last between requests. Vercel doesn't store anything after a request ends so we need Neon to store anything that has to be remembered
- We use neon to store users, games, packs and puzzles, rate-limit counters, and the
  puzzle images
- The free plan never bills you
- The limits that matter for us are 100 CU-hours a month, 1 GB of storage, and 5 GB a month of data that is sent out of Neon (also called egress)
- When compute hours or transfer is used up Neon suspends the projects database until next month and when the 1 GB of storage is used up reads still work, but inserts, updates, and deletes all fail and only the affected project goes down e.g. if production runs out, dev and preview keep working.
- Neon never deletes your data when a limit is hit
- After 5 minutes without queries, Neon turns off the database's compute which saves CU hours.

Github

- runs CI (Github Actions) and hosts the code and private content repo
- This is free because Github Actions is free for public repos

CLIP

- CLIP is a free open source AI model that matches pictures to words
- It is free because it runs offline on our laptops and never on a request so there is no API and no per call cost

Openverse

- Openverse is a free search engine for openly licensed images
- We use it to find puzzle photos we're allowed to use
- It is free because Openverses's API is anonymous and free without an API key.
- Openverse only runs from our laptops by hand and never in the live app.

## 3. How we limited use

- We created login and sign up limits login tries per username (10 per 15 minutes), login tries per IP address (30 per 15 mins), sign ups per IP address (5 per hour), login tries per remembered device (10 per 15 minutes).
- We create limits to changing passwords and deleting an account (10 per 15 minutes per user, 30 per IP).
- IPv6 addresses are counted per /64 block so changing addresses doesn't escape our limits
- New games per player (30 per hour), new games per IP address (300 per hour), moves per player (120 per minute), moves per IP address (600 per minute), unfinished games per pack per player (10 at any time). All counters are stored in postgres.
- At most 10 sessions per user on the game (with each lasting 30 days and logging in deletes the extra and expired ones)
- The sweep runs once a day 4:17 UTC. It deletes expired sessions and rate limit rows, whose windows started more than 1 hour ago. CRON_SECRET protects it so nobody else can trigger it.
- Images are cached for 1 year, and requests with a query string are refused.
- These limits cover every mode: practice, the daily, and Stanford all use the same start limit
- These counters are shared across all of Vercel's servers, the IP limit is checked first, and IPs are stored only as scrambled hashes.

## 4. Known gaps

- Invocation quota: one IP address can still use up Vercel's 1M invocations, because a refused request still runs a function. The Hobby plan that we are on pauses instead of billing us so someone using all 1M calls would cause downtime for the site.
- Neon compute: a slow, steady trickle of requests keeps the database awake and uses up its compute hours, and every refused request still runs one database query. When the CU-hours run out, the project's database is suspended until the next month however only that project goes down there is no charge to us.
