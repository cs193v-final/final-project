import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import sample from "@/puzzles/sample.json" with { type: "json" };

import { E2E_DAILY_THEME as THEME, E2E_PUZZLE_IDS as puzzleIds, scheduleE2eDaily } from "./e2e-content";
import { guess, startRound } from "./helpers";

// The daily challenge end to end (#58), on a real database: the intro, a whole
// game, and "one game per player per day" across a reload. Needs a migrated
// and seeded database (CI runs `db:migrate` and `db:seed` first), because it
// schedules today's daily with the practice puzzles (e2e/e2e-content.ts).
// Today already has real content scheduled? Then the test is skipped rather
// than replacing it.

let scheduledHere = false;

test.beforeAll(async () => {
  test.skip(!process.env.DATABASE_URL, "needs DATABASE_URL (a migrated and seeded database)");
  scheduledHere = await scheduleE2eDaily();
});

// Cleanup runs once after every project: e2e/global-teardown.ts.

test.beforeEach(() => {
  test.skip(!scheduledHere, "today already has real daily content");
});

test("plays today's daily from the home screen to the result, once", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Play today's" }).click();
  await expect(page).toHaveURL(/\/daily$/u);

  // The intro: today's theme and the number of images, before anything starts.
  await expect(page.getByRole("heading", { name: `Today: ${THEME}` })).toBeVisible();
  await expect(page.getByText(`${puzzleIds.length} images, the same for everyone.`, { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Start today's challenge" }).click();

  // Play it through (#255): start each round and answer it (no Skip; waiting out each clock takes 30 s).
  for (let i = 1; i <= puzzleIds.length; i++) {
    await expect(page.getByText(`Image ${i} of ${puzzleIds.length}`)).toBeVisible();
    await startRound(page);
    await guess(page, sample.find((p) => p.id === puzzleIds[i - 1])!.answer);
    const next = i === puzzleIds.length ? "See results" : "Next image";
    await page.getByRole("button", { name: next }).click();
  }

  // The result, with no way to play today's again.
  await expect(page.getByText("That's today's challenge.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Play again" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/daily$/u);

  // The result panel: countdown, Share, Home, and per-image stats.
  await expect(page.getByText("The next one starts in", { exact: false })).toBeVisible();
  // Two ways home on the result: the page's "← Home" (like /play) and the result panel's Home button.
  const homes = page.getByRole("link", { name: "Home", exact: true });
  await expect(homes).toHaveCount(2);
  for (const home of await homes.all()) await expect(home).toHaveAttribute("href", "/");
  const stats = page.getByRole("region", { name: "How you did on each image" });
  // Another run of this test (the other browser project) may have finished first.
  await expect(stats.getByText(/You're the first to finish today|Overall you did better than \d+% of the \d+ other/u)).toBeVisible();

  // Share copies a spoiler-free text: squares and a score, no answers.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => Object.defineProperty(navigator, "share", { value: undefined })); // use the clipboard path
  await page.getByRole("button", { name: "Share result" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Copied to the clipboard" })).toBeVisible();
  const shared = await page.evaluate(() => navigator.clipboard.readText());
  expect(shared).toMatch(new RegExp(`daily · \\w+ \\d+ · ${THEME.replace(/[()]/gu, "\\$&")}\\n[⬛🟩🟨🟧🟥]{${puzzleIds.length}} \\d+/\\d+`, "u"));
  for (const puzzle of sample) expect(shared.toLowerCase()).not.toContain(puzzle.answer.toLowerCase());

  // Share image: where files can't be shared, the card is downloaded as a PNG (#321).
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Share image" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^squint-daily-\w+-\d+\.png$/u);
  const png = await readFile(await download.path());
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  await expect(page.getByRole("status").filter({ hasText: "Saved the image" })).toBeVisible();

  // Coming back the same day shows the same result, not the intro or a new game.
  await page.reload();
  await expect(page.getByText("That's today's challenge.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start today's challenge" })).toHaveCount(0);
});

test("a game in progress picks up where it was after a reload", async ({ page }) => {
  await page.goto("/daily");
  await page.getByRole("button", { name: "Start today's challenge" }).click();
  await expect(page.getByText(`Image 1 of ${puzzleIds.length}`)).toBeVisible();
  await startRound(page);
  await guess(page, sample.find((p) => p.id === puzzleIds[0])!.answer);
  await page.getByRole("button", { name: "Next image" }).click();
  await expect(page.getByText(`Image 2 of ${puzzleIds.length}`)).toBeVisible();

  await page.reload();
  await expect(page.getByText(`Image 2 of ${puzzleIds.length}`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start today's challenge" })).toHaveCount(0);
});
