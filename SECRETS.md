# SECRETS.md

## 1. Title and Introduction

SECRETS.md stores a list of secrets and where to find each one. It never contains the real values. The contents of this file include:

- every secret and credential the project uses;
- where each is stored, for each tier (dev, preview, production), and that each tier has its own value;
- how each is kept safe (who and what can read it);
- where the backups are (somewhere agents and servers can't reach);
- how leaks are caught;
- how to rotate each one if it leaks.

## 2. The list of secrets and where to find each one

DATABASE_URL: the pooled Postgres connection the app uses.

- Dev: .env.local.
- Preview and production: Vercel, each marked Secret and each a separate Neon project.

DATABASE_URL_UNPOOLED: the direct connection for migrations.

- Dev: .env.local.
- Preview and production: Vercel, each marked Secret and each a separate Neon project.

DATA_ENCRYPTION_KEY: the master key protects usernames and their lookup index, every saved game state, and login device tokens.

- Dev: .env.local.
- Preview and production: Vercel, marked Secret, a different key for each.

RATE_LIMIT_HMAC_KEY: the key used to scramble visitors' IP addresses before they're
stored for rate limiting

- Dev: Unset on purpose the code makes a random key each time the server starts
- Preview and production: Vercel, marked Secret, a different key for each.

CRON_SECRET: this is a password that protects our daily cleanup job which happens once a day at 04:17 UTC.

- Dev: unset
- Preview and production: Vercel, marked Secret, a different value for each

TEST_USER_PASSWORD: the password that the command `npm run db:test-user -- <username>` gives a test account it creates that is used for testing logins locally.

- Dev only and optional never used in preview and production
- this is the password for a throwaway account never a real password

## 3. How they're stored safely

### Kept out of git:

- gitignore ignores every .env\* file except for .env.example
- gitleaks works in three layers
  1. pre-commit hook: `.githooks/pre-commit` runs gitleaks on what you are commiting
  2. pre-push hook: `.githooks/pre-push` scans again before anything leaves your computer.
  3. CI: the "Secret scan + hook tests(gitleaks)" job is a required check on main hence a PR with a secret can't merge.
- `scripts/install-gitleaks.sh` installs gitleaks and turns the hooks on. `npm ci` also turns them on, through the `prepare` and `scripts/enable-hooks.sh` scripts

### Vercel

- Vercel environment variables marked Secret are never shown to the user (not in the dashboard or anywhere else).
- They are encrypted and only decrypted when they are handed back to your app.
- Only your app gets them at buildtime and runtime. In our code, only server-side code reads them.

## 4. Backups

All backups (DATABASE_URLs, DATA_ENCRYPTION_KEYs, RATE_LIMIT_HMAC_KEYs, and CRON_SECRETS) are stored in a locked notes app file created by Jacky Law.

## 5. Catching leaks

- The gitleaks pre-commit and pre-push hooks that are installed on every computer (`scripts/install-gitleaks.sh` installs gitleaks and turns them on)
- The secret CI scan: "Secret scan + hook tests (gitleaks)" job. This is a required check on main, so a PR containing a secret can't merge, even from someone whose hooks aren't set up.

## 6. Rotating Keys

### Database URLs

Rotate:

1. In the Neon console, go to the project, then Branches, then Roles, and choose Reset password.
2. Copy the new URLs.
3. `vercel env rm DATABASE_URL <tier>`, then `vercel env add DATABASE_URL <tier> --sensitive`.
4. Do the same for `DATABASE_URL_UNPOOLED`, then redeploy.

- The old password stops working the moment you reset it.

### Data Encryption Keys

Rotate: you can't just swap it, because everything encrypted under the old key becomes unreadable. There's no re-encryption script for usernames. The realistic step is:

1. make a new key;
2. wipe that tier's accounts and games;
3. redeploy.

### RATE_LIMIT_HMAC_KEY

Rotate: Rate-limit counts start over. Nothing else breaks.

1. Make a new one with `openssl rand -base64 32`.
2. `vercel env rm` / `vercel env add --sensitive` for each tier.
3. Redeploy.

### CRON_SECRET

Rotate:

1. Run `openssl rand -base64 32`.
2. `vercel env rm CRON_SECRET production`, then `vercel env add CRON_SECRET production --sensitive`.
3. Do the same for preview, then redeploy.

### TEST_USER_PASSWORD

Rotate:

- Log in as that test user and change the password on the /account page
- Alternatively, delete the account and run the script again with the new password

## 7. If a real secret leaks

If a secret leaks follow these steps:

- Rotate it following the rules above
- Remove it from the code in a new PR
- The secret is still in old commits, so CI's full history scan will fail. Add the finding fingerprint to .gitleaksignore, with a note saying what was rotated and when. A leaked Neon URL produces two findings, the URL and its password, so add both.

refer to README.md for more instructions.
