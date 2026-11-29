import { expect, test } from "@playwright/test";

import sample from "@/puzzles/sample.json" with { type: "json" };

import { E2E_PUZZLE_IDS as puzzleIds, E2E_STANFORD_THEME as THEME, loadE2eStanford } from "./e2e-content";
import { guess, startRound } from "./helpers";

// Stanford mode end to end (#65), on a real database: pick it on the home
// screen, play the pack through, see each image's credit, and finish. Needs a
// migrated and seeded database (CI runs `db:migrate` and `db:seed` first).
//
// The real Stanford pack is private and never in the repo, so this loads an
// obviously fake one made of the practice puzzles (e2e/e2e-content.ts). A
// database that already has a real Stanford pack is left alone and the test
// is skipped. Cleanup runs once after every project: e2e/global-teardown.ts.

let loadedHere = false;

test.beforeAll(async () => {
  test.skip(!process.env.DATABASE_URL, "needs DATABASE_URL (a migrated and seeded database)");
  loadedHere = await loadE2eStanford();
});

test.beforeEach(() => {
  test.skip(!loadedHere, "the database already has a real Stanford pack");
});

test("plays Stanford mode from the home screen to the final score, with every image credited", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Play Stanford" }).click();
  // 10 s, not the default 5: a cold server compiles or loads the page first.
  await expect(page).toHaveURL(/\/stanford(\?game=[0-9a-f-]+)?$/u, { timeout: 10_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Stanford");
  // The intro is cached for about a minute, so a server that saw /stanford
  // before this test's pack existed may still say it's coming soon.
  await expect(page.getByText(`${THEME} · ${puzzleIds.length} images`)).toBeVisible({ timeout: 10_000 });

  // A refresh resumes the game: its id is in the URL.
  await expect(page.getByText(`Image 1 of ${puzzleIds.length}`)).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/stanford\?game=[0-9a-f-]+$/u);

  for (let i = 1; i <= puzzleIds.length; i++) {
    await expect(page.getByText(`Image ${i} of ${puzzleIds.length}`)).toBeVisible();
    await expect(page.getByText(/^Photo:/u)).toHaveCount(0); // no credit before the round ends
    // Timed rounds (#255): start the round and answer it.
    await startRound(page);
    await guess(page, sample.find((p) => p.id === puzzleIds[i - 1])!.answer);
    await expect(page.getByText(/^Photo:/u)).toBeVisible();
    const next = i === puzzleIds.length ? "See results" : "Next image";
    await page.getByRole("button", { name: next }).click();
  }

  await expect(page.getByRole("heading", { name: "Stanford complete" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Play again" })).toBeVisible();
});
