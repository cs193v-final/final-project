import { expect, test, type Page } from "@playwright/test";
import { MODES } from "@/components/modes";
import { GAME_NAME } from "@/site";
import { finishPractice, homeLink, siteNav, skipLink, startRoundButton, tabToStartPractice, waitForAccountLinks } from "./helpers";

// The home screen and navigation in a real browser (#50): the mode picker,
// and a way home from every screen, by mouse, keyboard and the Back button.
// Modes come from `MODES`, so marking a mode available doesn't need a test change.

const picker = (page: Page) => page.getByRole("region", { name: "Choose a mode" });

/** `/play`, optionally with the server game's id once games run on the server (#54). */
const PLAY_URL = /\/play(\?game=[0-9a-f-]+)?$/;

/**
 * Wait until the practice game is on screen. With server-side games (#54) it
 * starts after the page loads, so leaving before then is its own case (tested
 * with #54), not what these navigation tests are about.
 */
async function waitForGame(page: Page) {
  // 10 s, not the default 5: the first request to a cold server loads the game from the database.
  await expect(page.getByText(/^Image 1 of \d+$/)).toBeVisible({ timeout: 10_000 });
}

test("the home screen lists every mode, and only playable ones are links", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(GAME_NAME);

  const cards = picker(page).getByRole("listitem");
  await expect(cards).toHaveCount(MODES.length);
  for (const [i, mode] of MODES.entries()) {
    const card = cards.nth(i);
    await expect(card.getByRole("heading")).toHaveText(mode.title);
    if (mode.status === "available") {
      await expect(card.getByRole("link", { name: mode.cta })).toHaveAttribute("href", mode.href);
      await expect(card.getByText("Coming soon")).toHaveCount(0);
    } else {
      await expect(card.getByText("Coming soon")).toBeVisible();
      await expect(card.getByRole("link")).toHaveCount(0);
    }
  }
});

test("the header links home from the game and the final score screen", async ({ page }) => {
  await page.goto("/");
  await expect(homeLink(page)).toHaveAttribute("aria-current", "page");

  await picker(page).getByRole("link", { name: "Start practice" }).click();
  await expect(page).toHaveURL(PLAY_URL);
  await waitForGame(page);
  await expect(homeLink(page)).not.toHaveAttribute("aria-current", "page");

  // Mid-game: home and back again.
  await homeLink(page).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(GAME_NAME);

  // From the final score screen.
  await page.goto("/play");
  await finishPractice(page);
  await homeLink(page).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(picker(page)).toBeVisible();
});

test("the whole trip works from the keyboard alone", async ({ page }) => {
  // Tab order: Skip to content, the home link, Leaderboard (#62), Log in (#53), then the playable modes (Daily, then Practice); see the helper.
  await tabToStartPractice(page);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(PLAY_URL);

  // The game puts focus on Start round (#255). Shift+Tab back to the header link.
  await expect(startRoundButton(page)).toBeFocused();
  for (let i = 0; i < 10 && !(await homeLink(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Shift+Tab");
  }
  await expect(homeLink(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/$/);
});

test("Skip to content comes first, shows when focused, and jumps past the header (WCAG 2.4.1)", async ({ page }) => {
  await page.goto("/");
  await waitForAccountLinks(page);
  await page.keyboard.press("Tab");
  await expect(skipLink(page)).toBeFocused();
  await expect(skipLink(page)).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#content$/);
  // The next Tab starts from the page's content, not the header: the first mode.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Play today's" })).toBeFocused();
  // Hidden again once focus leaves it.
  await expect(skipLink(page)).not.toBeInViewport();
});

/**
 * Waits until no request has been in flight for `quietMs` (#170). Unlike
 * `waitForLoadState("networkidle")`, this also works after client-side
 * navigations (Back, Forward, `?game=`), which stay in one document: Playwright
 * reports networkidle once per document (review of #323). Gives up after
 * `timeoutMs`, so a long-lived request can't hang the test.
 */
function trackRequests(page: Page) {
  let inFlight = 0;
  let lastChange = Date.now();
  const change = (delta: number) => {
    inFlight += delta;
    lastChange = Date.now();
  };
  page.on("request", () => change(1));
  page.on("requestfinished", () => change(-1));
  page.on("requestfailed", () => change(-1));
  return async function settled({ quietMs = 300, timeoutMs = 5_000 } = {}) {
    const giveUpAt = Date.now() + timeoutMs;
    while (!(inFlight <= 0 && Date.now() - lastChange >= quietMs) && Date.now() < giveUpAt) {
      await page.waitForTimeout(50);
    }
  };
}

test("the browser's Back and Forward buttons move between home and the game", async ({ page }) => {
  const settled = trackRequests(page);
  await page.goto("/");
  await picker(page).getByRole("link", { name: "Start practice" }).click();
  await expect(page).toHaveURL(PLAY_URL);
  await waitForGame(page);
  // Let each page settle before the next history move (#170). Back and Forward
  // a few milliseconds apart, with the router still syncing `?game=` or home's
  // link prefetches still in flight, can leave Next's router on home after
  // Forward (the game stays hidden in its preserved, inactive route). No
  // person presses them that fast; the test isn't about that race.
  await settled();
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(picker(page)).toBeVisible();
  await settled();
  await page.goForward();
  await expect(page).toHaveURL(PLAY_URL);
  await waitForGame(page);
});

test("the header links to today's leaderboard, which asks a logged-out player to log in (#62)", async ({ page }) => {
  await page.goto("/play");
  await siteNav(page).getByRole("link", { name: "Leaderboard" }).click();
  await expect(page).toHaveURL(/\/leaderboard$/);
  await expect(page.getByRole("heading", { level: 1, name: "Leaderboard" })).toBeVisible();
  await expect(siteNav(page).getByRole("link", { name: "Leaderboard" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("main").getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login?next=%2Fleaderboard");
});

test("a page that doesn't exist shows our 404, with the way home and to practice (#229)", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
  await expect(page).toHaveTitle(`Page not found · ${GAME_NAME}`);
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Start practice" })).toHaveAttribute("href", "/play");

  // The page's own Home link, then the header's.
  await main.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(GAME_NAME);
  await page.goto("/no-such-page");
  await homeLink(page).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(picker(page)).toBeVisible();
});

test("nothing scrolls sideways on the home screen or in the game", async ({ page }) => {
  for (const path of ["/", "/play"]) {
    await page.goto(path);
    await expect(page.getByRole("banner")).toBeVisible();
    if (path === "/play") await waitForGame(page); // measure the game's layout, not the loading text
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `horizontal overflow on ${path}`).toBe(0);
  }
});
