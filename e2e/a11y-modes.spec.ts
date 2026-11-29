import { randomBytes } from "node:crypto";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import pg from "pg";
import { usernameIndex } from "@/auth/user-row";
import { Vault } from "@/crypto/vault";
import sample from "@/puzzles/sample.json" with { type: "json" };
import { checkScreenFully } from "./a11y-checks";
import {
  E2E_DAILY_THEME,
  E2E_PUZZLE_IDS as puzzleIds,
  E2E_STANFORD_THEME,
  loadE2eStanford,
  scheduleE2eDaily,
} from "./e2e-content";
import { guess, siteNav, startRound, waitForAccountLinks } from "./helpers";

// Accessibility of the pages and states added for the final (#233): Stanford
// mode (#65), the daily intro and result with its streak and share box (#58,
// #63), the streak on the home screen (#63), and "This game can't be loaded
// anymore" (#164). Each screen gets every check a11y.spec.ts and
// contrast.spec.ts run (e2e/a11y-checks.ts), in light and dark mode, on the
// desktop and the phone project.
//
// Not covered here:
// - The leaderboard (#62) is in a11y.spec.ts.
// - Stanford's "coming soon" state: the Stanford spec loads a pack in parallel,
//   so this run can't count on there being none. It's the same paragraph and
//   button the other audited pages use.
// - The Beat the AI badge (#66): the practice puzzles have no AI results, and
//   the timed round screen replaces it (#278, #301).
// The round screen itself (#256, #301) is audited when it's wired into the
// modes; a manual keyboard and screen-reader pass is noted on #233.

let dailyHere = false;
let stanfordHere = false;

test.beforeAll(async () => {
  test.skip(!process.env.DATABASE_URL, "needs DATABASE_URL (a migrated and seeded database)");
  [dailyHere, stanfordHere] = await Promise.all([scheduleE2eDaily(), loadE2eStanford()]);
});

/** The answer to image `i` (1-based) of the e2e packs. */
const answerAt = (i: number) => sample.find((p) => p.id === puzzleIds[i - 1])!.answer;

/** Start and answer image `i` (timed rounds, #255: there's no Skip). */
async function answerImage(page: Page, i: number) {
  await expect(page.getByText(`Image ${i} of ${puzzleIds.length}`)).toBeVisible();
  await startRound(page);
  await guess(page, answerAt(i));
}

/** Answer every image, then press See results. */
async function answerToResults(page: Page) {
  for (let i = 1; i <= puzzleIds.length; i++) {
    await answerImage(page, i);
    await page.getByRole("button", { name: i === puzzleIds.length ? "See results" : "Next image" }).click();
  }
}

/** A database client for the test's own setup and cleanup. */
async function withClient<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * Sign up a fresh user, unique across color schemes, projects, workers and
 * runs (at most 18 characters; the limit is 20), and return its username.
 */
async function signUp(page: Page, testInfo: TestInfo, colorScheme: string): Promise<string> {
  const username = `ax${colorScheme[0]}${testInfo.project.name[0]}${testInfo.workerIndex % 1000}_${randomBytes(4).toString("hex")}`;
  await page.goto("/register");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).not.toHaveURL(/\/register/);
  await expect(siteNav(page).getByRole("button", { name: "Log out" })).toBeVisible();
  return username;
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("Stanford mode meets WCAG 2.2 AA: the intro, a round with its credit, the final score", async ({ page }) => {
      test.skip(!stanfordHere, "the database already has a real Stanford pack");
      await page.goto("/stanford");
      // The intro is cached for about a minute (see stanford.spec.ts).
      await expect(page.getByText(`${E2E_STANFORD_THEME} · ${puzzleIds.length} images`)).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText(`Image 1 of ${puzzleIds.length}`)).toBeVisible({ timeout: 10_000 });
      await waitForAccountLinks(page);
      await checkScreenFully(page, "Stanford, first image");

      await answerImage(page, 1);
      await expect(page.getByText(/^Photo:/u)).toBeVisible();
      await checkScreenFully(page, "Stanford, a round's credit");

      await page.getByRole("button", { name: "Next image" }).click();
      for (let i = 2; i <= puzzleIds.length; i++) {
        await answerImage(page, i);
        await page.getByRole("button", { name: i === puzzleIds.length ? "See results" : "Next image" }).click();
      }
      await expect(page.getByRole("heading", { name: "Stanford complete" })).toBeVisible();
      await checkScreenFully(page, "Stanford complete");
    });

    test("the daily meets WCAG 2.2 AA logged out: the intro and the result with its share box", async ({ page }) => {
      test.skip(!dailyHere, "today already has real daily content");
      await page.goto("/daily");
      await expect(page.getByRole("heading", { name: `Today: ${E2E_DAILY_THEME}` })).toBeVisible();
      await waitForAccountLinks(page);
      await checkScreenFully(page, "daily intro");

      await page.getByRole("button", { name: "Start today's challenge" }).click();
      await answerToResults(page);
      await expect(page.getByText("That's today's challenge.", { exact: false })).toBeVisible();
      // Logged out, the result invites a login for a streak (#63).
      await expect(page.getByText("Want a daily streak?", { exact: false })).toBeVisible();
      await checkScreenFully(page, "daily result, logged out");
    });

    test("the streak meets WCAG 2.2 AA on the daily result and the home screen", async ({ page }, testInfo) => {
      test.skip(!dailyHere, "today already has real daily content");
      // It signs up a real user and deletes it afterwards, which needs the key
      // in this process's environment too (CI sets it), like a11y.spec.ts.
      test.skip(!process.env.DATA_ENCRYPTION_KEY, "needs DATA_ENCRYPTION_KEY to clean up its user");
      let username: string | undefined;
      try {
        username = await signUp(page, testInfo, colorScheme);
        await page.goto("/daily");
        await page.getByRole("button", { name: "Start today's challenge" }).click();
        await answerToResults(page);
        const streak = page.getByRole("region", { name: "Daily streak" });
        await expect(streak).toBeVisible();
        await checkScreenFully(page, "daily result, with a streak");

        await page.goto("/");
        await expect(page.getByRole("region", { name: "Daily streak" })).toBeVisible();
        await checkScreenFully(page, "home, with a streak");
      } finally {
        if (username !== undefined) {
          const index = usernameIndex(Vault.fromEnv(), username);
          // Found by the same keyed hash login uses; sessions and games cascade.
          await withClient((client) => client.query("DELETE FROM users WHERE username_index = $1", [index]));
        }
      }
    });

    test(`"This game can't be loaded anymore" meets WCAG 2.2 AA`, async ({ page }) => {
      await page.goto("/play");
      await expect(page).toHaveURL(/\/play\?game=[0-9a-f-]+$/u, { timeout: 10_000 });
      const gameId = new URL(page.url()).searchParams.get("game")!;
      try {
        // Break this game's stored state, as a key or format change would (#164).
        await withClient((client) =>
          client.query("UPDATE games SET state_encrypted = 'not a sealed state', state = NULL WHERE id = $1", [gameId]),
        );
        await page.reload();
        await expect(page.getByText("This game can't be loaded anymore.", { exact: false })).toBeVisible();
        await waitForAccountLinks(page);
        await checkScreenFully(page, "a game that can't be loaded");
      } finally {
        // Don't leave a broken game in a shared database.
        await withClient((client) => client.query("DELETE FROM games WHERE id = $1", [gameId]));
      }
    });
  });
}
