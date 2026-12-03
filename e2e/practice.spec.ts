import { expect, test, type Page, type Response } from "@playwright/test";
import { parsePuzzles } from "@/game/puzzles";
import { TIMED_SCORING_CONFIG } from "@/game/scoring-config";
import type { Puzzle } from "@/game/types";
// The same data as SAMPLE_PUZZLES (`@/puzzles`). Playwright runs specs as
// native ES modules, which need the JSON import attribute that Next adds for us.
import sample from "@/puzzles/sample.json" with { type: "json" };
import { guess, guessBox, startRound, startRoundButton } from "./helpers";

// The whole practice game in a real browser (#44), with timed rounds (#255):
// start screen → /play → Start round, wrong guess, correct guess → final
// score → Play again. Answers come from the puzzle data. Points depend on real
// time, so they're read from the screen and checked against
// TIMED_SCORING_CONFIG's bounds. (The time-out is played in full-flow.spec.ts.)
//
// Since #54 the game runs on the server (Server Actions + Postgres), so these
// tests need DATABASE_URL pointing at a migrated database (README → Testing).
// They also check that no answer reaches the browser while a round is played.

const puzzles = parsePuzzles(sample);
const count = puzzles.length;

function puzzleAt(i: number) {
  const p = puzzles[i];
  if (!p) throw new Error(`The practice game needs at least ${i + 1} puzzles`);
  return p;
}

// The game's status, not the header's login confirmation (#134).
const status = (page: Page) => page.getByRole("main").getByRole("status");
const score = (page: Page) => page.getByText(/^Score \d+$/);
/** The photo while the clock runs: a canvas the puzzle's effect is drawn on (#257). */
const hiddenPhoto = (page: Page) => page.getByRole("img", { name: "The photo to guess, still hidden" });

/** The points the round just over earned, from the round result's "+6,212 points in 4.2 s". */
async function roundPoints(page: Page): Promise<number> {
  const text = (await page.getByRole("region", { name: "Round result" }).getByText(/^\+[\d,]+ points?/).textContent()) ?? "";
  return Number(/\+([\d,]+)/.exec(text)![1]!.replaceAll(",", ""));
}

/**
 * Where `puzzle`'s answer (or an accepted answer) appears in `body`, if
 * anywhere. Case-insensitive. Nothing is masked: since #52 puzzle ids and
 * image names are opaque, so even the full-image path (sent until #57) gives
 * nothing away.
 */
function findAnswer(body: string, puzzle: Puzzle): string | undefined {
  const text = body.toLowerCase();
  return [puzzle.answer, ...puzzle.acceptedAnswers].find((a) => text.includes(a.toLowerCase()));
}

/**
 * Records every Server Action response (POSTs from the page) so a test can
 * check, round by round, that none sent the current puzzle's answer while it
 * was being played.
 */
async function watchServerActions(page: Page) {
  // Server Action responses are streamed, and Chromium doesn't keep every
  // streamed body for `response.text()`. So pass them through a route
  // instead: fetch each one here, keep its body, and hand it to the page.
  let pending: string[] = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !(await request.headerValue("next-action"))) return route.fallback();
    const response = await route.fetch();
    const body = await response.text();
    pending.push(body);
    await route.fulfill({ response, body });
  });
  return {
    /** Every action response since the last call contains no answer to `puzzle`. */
    async expectNoAnswer(puzzle: Puzzle) {
      const responses = pending;
      pending = [];
      expect(responses.length, "expected Server Action responses to check").toBeGreaterThan(0);
      for (const body of responses) {
        expect(body, "a Server Action response should carry a GameView").toContain('"gameId"');
        const leaked = findAnswer(body, puzzle);
        expect(leaked, `a Server Action response contained "${leaked}" while it was being guessed`).toBeUndefined();
      }
    },
    /** Forget responses that may legitimately contain an answer (the round just ended). */
    skip() {
      pending = [];
    },
  };
}

test("plays the practice game from the start screen to the final score and again", async ({ page }) => {
  test.skip(count < 3, "the flow below uses three images");
  const actions = await watchServerActions(page);

  // Start screen. /play starts a server game and puts its id in the URL.
  await page.goto("/");
  await page.getByRole("link", { name: "Start practice" }).click();
  await expect(page).toHaveURL(/\/play\?game=[0-9a-f-]{36}$/);
  await expect(page.getByText(`Image 1 of ${count}`)).toBeVisible();
  await expect(score(page)).toHaveText("Score 0");
  // Ready: what the image starts at, and no photo until Start round (#255).
  // The first round's ready screen explains the rules, from the game's scoring (#282).
  const rules = page.getByRole("region", { name: "How to play" });
  await expect(rules).toContainText(`a correct guess scores ${TIMED_SCORING_CONFIG.maxPoints.toLocaleString("en-US")} points`);
  await expect(rules).toContainText(`After ${TIMED_SCORING_CONFIG.limitSeconds} seconds the round ends with 0. Wrong guesses cost nothing.`);
  await expect(page.locator("[data-monitor]").getByRole("img")).toHaveCount(0);
  await expect(startRoundButton(page)).toBeFocused();

  // Image 1: start, a wrong guess (it costs nothing), then the right answer.
  const first = puzzleAt(0);
  await startRound(page);
  // The photo behind the puzzle's effect (#257), with the live score and the clock.
  await expect(hiddenPhoto(page)).toBeVisible();
  await expect(page.getByRole("timer", { name: "Points if you guess now" })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Time" })).toBeVisible();
  await guess(page, "definitely not the answer");
  await expect(status(page)).toContainText("Not it: “definitely not the answer” (1 wrong guess)");
  await actions.expectNoAnswer(first); // start, Start round, wrong guess
  // Case and extra spaces don't matter.
  await guess(page, `  ${first.answer.toUpperCase()} `);
  // Contains, not equals: the status line also shows a ✓ icon before the text (#48).
  await expect(status(page)).toContainText(`Correct! It's ${first.answer}.`);
  const firstPoints = await roundPoints(page);
  expect(firstPoints).toBeGreaterThanOrEqual(TIMED_SCORING_CONFIG.minPoints);
  expect(firstPoints).toBeLessThanOrEqual(TIMED_SCORING_CONFIG.maxPoints);
  await expect(score(page)).toHaveText(`Score ${firstPoints}`);
  // The image credit only appears once the round is over.
  await expect(page.getByText(/^Photo:/)).toBeVisible();
  actions.skip(); // the correct guess's response shows the answer, as it should
  await page.getByRole("button", { name: "Next image" }).click();

  // The remaining images: start and guess right away, using an alternate answer if there is one.
  let total = firstPoints;
  for (let i = 1; i < count; i++) {
    const p = puzzleAt(i);
    await expect(page.getByText(`Image ${i + 1} of ${count}`)).toBeVisible();
    await expect(page.getByRole("region", { name: "How to play" })).toHaveCount(0); // only the first round explains the rules
    await expect(page.getByText(/^Photo:/)).toBeHidden();
    await startRound(page);
    await actions.expectNoAnswer(p);
    await guess(page, p.acceptedAnswers[0] ?? p.answer);
    // The server sends only the canonical answer, never the alternate that matched.
    await expect(status(page)).toContainText(`Correct! It's ${p.answer}.`);
    await expect(status(page)).not.toContainText("you said");
    total += await roundPoints(page);
    await expect(score(page)).toHaveText(`Score ${total}`);
    actions.skip();
    await page.getByRole("button", { name: i === count - 1 ? "See results" : "Next image" }).click();
  }

  // Final score screen: each image's time and points.
  await expect(page.getByRole("heading", { name: "Practice complete" })).toBeFocused();
  await expect(page.getByText(/^You scored/)).toHaveText(
    `You scored ${total} out of ${TIMED_SCORING_CONFIG.maxPoints * count}`,
  );
  const rows = page.getByRole("listitem");
  await expect(rows).toHaveCount(count);
  await expect(rows.nth(0)).toContainText(`1. ${first.answer} ✓ correct`);
  await expect(rows.nth(0)).toContainText(/Got it in \d+\.\d s, 1 wrong guess/);

  // Play again starts a new server game from image 1 with no points.
  const finishedUrl = page.url();
  actions.skip(); // the finished game's last response; checked below from the new game on
  await page.getByRole("button", { name: "Play again" }).click();
  await expect(page.getByText(`Image 1 of ${count}`)).toBeVisible();
  await expect(score(page)).toHaveText("Score 0");
  await expect(startRoundButton(page)).toBeVisible();
  await expect(page).not.toHaveURL(finishedUrl);
  await actions.expectNoAnswer(first);
});

test("a guess a letter or two off gets Did you mean …?, and one press takes the answer", async ({ page }) => {
  const first = puzzleAt(0);
  await page.goto("/play");
  await startRound(page);
  // Two letters off: still a wrong guess, but the server offers the answer.
  const near = `zz${first.answer.slice(2)}`;
  await guess(page, near);
  await expect(status(page)).toContainText(`Not it: “${near.toLowerCase()}” (1 wrong guess). So close!`);
  const offer = page.getByRole("button", { name: `Did you mean ${first.answer}?` });
  await expect(offer).toBeVisible();
  await expect(offer).toBeInViewport({ ratio: 1 });
  await offer.click();
  await expect(status(page)).toContainText(`Correct! It's ${first.answer}.`);
  await expect(page.getByRole("button", { name: /Did you mean/ })).toHaveCount(0);
});

test("a refresh resumes the game, and the page HTML has no answer for the round being played", async ({ page }) => {
  const first = puzzleAt(0);
  await page.goto("/play");
  await expect(page).toHaveURL(/\/play\?game=/);
  await startRound(page);
  await guess(page, "definitely not the answer");
  await expect(status(page)).toContainText("Not it: “definitely not the answer” (1 wrong guess)");

  const url = page.url();
  const response = await page.reload();
  expect(page.url()).toBe(url);
  const html = (await response?.text()) ?? "";
  expect(html).toMatch(/Image (<!-- -->)?1(<!-- -->)? of/); // the server rendered the game itself
  expect(findAnswer(html, first), "the page HTML contained an answer").toBeUndefined();

  // The round's clock kept running on the server: still playing, with its wrong guess.
  await expect(page.getByText(`Image 1 of ${count}`)).toBeVisible();
  await expect(guessBox(page)).toBeVisible();
  await expect(status(page)).toContainText("(1 wrong guess)");
  await expect(page.getByRole("timer", { name: "Points if you guess now" })).toBeVisible();

  // And play carries on from there.
  await guess(page, first.answer);
  await expect(status(page)).toContainText(`Correct! It's ${first.answer}.`);
});

test("another browser can't open or play someone else's game", async ({ page, browser }) => {
  await page.goto("/play");
  await expect(page).toHaveURL(/\/play\?game=/);
  await expect(startRoundButton(page)).toBeVisible();

  // A second browser context has its own (or no) owner cookie.
  const other = await browser.newContext();
  const stranger = await other.newPage();
  await stranger.goto(page.url());
  // (Next.js adds an empty route-announcer alert of its own.)
  await expect(stranger.getByRole("alert").filter({ hasText: "We couldn't find that game" })).toBeVisible();
  await expect(stranger.getByRole("button", { name: "Start round" })).toHaveCount(0);
  await other.close();
});

test("the browser's JavaScript doesn't contain the puzzle answers", async ({ page }) => {
  const scripts: Response[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script") scripts.push(response);
  });
  await page.goto("/play");
  await startRound(page);
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) {
    const body = await script.text();
    for (const p of puzzles) {
      expect(findAnswer(body, p), `${script.url()} contains an answer`).toBeUndefined();
    }
  }
});

test("leaving /play while the game is still starting stays on the start screen", async ({ page }) => {
  // Hold the start action's response until the player has left /play, so
  // this doesn't depend on how fast the server is.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let sawStart!: () => void;
  const startSent = new Promise<void>((resolve) => (sawStart = resolve));
  let delivered!: () => void;
  const startDelivered = new Promise<void>((resolve) => (delivered = resolve));
  await page.route("**/play*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !(await request.headerValue("next-action"))) return route.fallback();
    sawStart();
    await held;
    // Fetch the whole response here and hand it over in one piece, so we know
    // when the page has it (the server still creates the game).
    const response = await route.fetch();
    await route.fulfill({ response, body: await response.text() }).catch(() => {}); // the page may have dropped it
    delivered();
  });

  await page.goto("/play");
  await startSent;
  await expect(page.getByText("Starting a new game…")).toBeVisible();
  // exact: the header's "<name> home" link also contains "home".
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("link", { name: "Start practice" })).toBeVisible();

  release();
  await startDelivered;
  // Give the page a couple of frames to (wrongly) act on the late result.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  const url = new URL(page.url());
  expect(url.pathname + url.search).toBe("/");
  await expect(page.getByRole("link", { name: "Start practice" })).toBeVisible();
});

/** A cut image (#57): `/img/<32 hex>.webp`. */
const IMAGE_URL = /\/img\/[0-9a-f]{32}\.webp/gu;
const distinctImageUrls = (text: string) => new Set(text.match(IMAGE_URL) ?? []);

test("a start that finishes while the next page is still loading doesn't pull the player back to /play (#316)", async ({ page }) => {
  // Force the order (review of #322): the start is held until the
  // leaderboard's request is on its way, and the leaderboard is held until the
  // page has the start's result. So the result always lands mid-navigation.
  let leaderboardRequested!: () => void;
  const requested = new Promise<void>((resolve) => (leaderboardRequested = resolve));
  let startAnswered!: () => void;
  const answered = new Promise<void>((resolve) => (startAnswered = resolve));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path === "/play" && (await request.headerValue("next-action"))) {
      await requested;
      const response = await route.fetch();
      await route.fulfill({ response, body: await response.text() }).catch(() => {});
      startAnswered();
      return;
    }
    // The click's own request, not a prefetch of the link (production builds prefetch links in view).
    if (request.method() === "GET" && path === "/leaderboard" && !(await request.headerValue("next-router-prefetch"))) {
      leaderboardRequested();
      await answered.then(() => new Promise((r) => setTimeout(r, 300)));
    }
    await route.fallback();
  });

  await page.goto("/play");
  await expect(page.getByText("Starting a new game…")).toBeVisible();
  await page.getByRole("navigation", { name: "Site" }).getByRole("link", { name: "Leaderboard" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Leaderboard" })).toBeVisible({ timeout: 10_000 });
  // Give the page a couple of frames to (wrongly) act on the start's result.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(new URL(page.url()).pathname).toBe("/leaderboard");
});

test("the browser loads only the current full photo before Start round, without showing it (#279, #255, #57)", async ({ page }) => {
  // Keep every Server Action response, as watchServerActions does.
  const responses: string[] = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !(await request.headerValue("next-action"))) return route.fallback();
    const response = await route.fetch();
    const body = await response.text();
    responses.push(body);
    await route.fulfill({ response, body });
  });
  const requested: string[] = [];
  page.on("request", (request) => requested.push(new URL(request.url()).pathname));

  await page.goto("/play");
  await expect(startRoundButton(page)).toBeVisible();
  // Before the start: the game's responses carry one image URL, the current round's full photo,
  // and the browser loads it (#279) without showing it.
  await expect.poll(() => new Set(responses.flatMap((body) => [...distinctImageUrls(body)])).size).toBe(1);
  const src = [...distinctImageUrls(responses.join("\n"))][0]!;
  await expect.poll(() => requested).toContain(src);
  await expect(page.locator("[data-monitor]").getByRole("img")).toHaveCount(0);

  await startRound(page);
  await expect(hiddenPhoto(page)).toBeVisible();
  // Only ever that one image, never another level.
  for (const body of responses) expect(distinctImageUrls(body).size, body.slice(0, 200)).toBeLessThanOrEqual(1);
  // Once the round is over the clear photo is shown as an <img>: the same one file.
  await guess(page, puzzleAt(0).answer);
  const image = page.getByRole("img", { name: "The photo, fully clear" });
  await expect(image).toHaveAttribute("src", src);
  await page.reload();
  await expect(image).toHaveAttribute("src", src);
  expect([...distinctImageUrls(await page.content())]).toEqual([src]);

  // The original photo in public/ was never fetched.
  expect(requested.filter((path) => path.startsWith("/puzzles/"))).toEqual([]);
});

test("on a slow phone connection, Start round waits for the photo, so it shows as soon as the clock runs (#279)", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "a throttled phone profile");
  test.skip(count < 2, "plays two images");
  await page.goto("/play");
  await startRound(page);
  await guess(page, puzzleAt(0).answer);
  await expect(status(page)).toContainText(`Correct! It's ${puzzleAt(0).answer}.`);

  // When photo 2 finished downloading (the only cut photo asked for after Next image), and when the round's start was sent.
  let afterNext = false;
  let photoDoneAt: number | null = null;
  page.on("requestfinished", (request) => {
    if (afterNext && photoDoneAt === null && distinctImageUrls(new URL(request.url()).pathname).size === 1) photoDoneAt = Date.now();
  });
  let startSentAt: number | null = null;
  let watchForStart = false;
  page.on("request", (request) => {
    if (watchForStart && startSentAt === null && request.method() === "POST" && request.headers()["next-action"]) startSentAt = Date.now();
  });

  // From here on, Chrome DevTools' "Slow 4G": 562.5 ms latency, about 1.4 Mbps down.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 562.5,
    downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8,
    uploadThroughput: (750 * 1024 * 0.9) / 8,
  });
  afterNext = true;
  await page.getByRole("button", { name: "Next image" }).click();
  await expect(page.getByText(`Image 2 of ${count}`)).toBeVisible();
  // Pressed at once, while photo 2 is still on its way: the start waits for it, and says so.
  watchForStart = true;
  await startRoundButton(page).click();
  await expect(status(page)).toHaveText("Loading the photo… The round starts as soon as it's in.");
  await expect(startRoundButton(page)).toHaveAttribute("aria-disabled", "true");

  // The round starts by itself once the photo is in. The score starts draining when the start's
  // response arrives: that's when the live score appears.
  await expect(page.getByRole("timer", { name: "Points if you guess now" })).toBeVisible({ timeout: 30_000 });
  // The effect's first frame is drawn within 0.5 s of that, from the photo already decoded, not after a download.
  await expect(hiddenPhoto(page)).toBeVisible({ timeout: 500 });
  // And the start went out only after the photo had arrived.
  expect(photoDoneAt, "photo 2 was downloaded").not.toBeNull();
  expect(startSentAt, "the start was sent").not.toBeNull();
  expect(startSentAt!).toBeGreaterThanOrEqual(photoDoneAt!);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
});

test("the controls under the image stay in the same place for a wide and a tall photo (#183)", async ({ page }) => {
  // Serve every image as a plain SVG of the given shape, so the test controls the photo's shape.
  async function controlsFor(w: number, h: number) {
    await page.unroute("**/*");
    await page.route("**/*", (route) =>
      route.request().resourceType() === "image"
        ? route.fulfill({
            contentType: "image/svg+xml",
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#888"/></svg>`,
          })
        : route.fallback(),
    );
    await page.goto("/play");
    await expect(startRoundButton(page)).toBeVisible({ timeout: 10_000 });
    await startRound(page);
    // The canvas appears once the photo has loaded and been drawn with its effect.
    await expect(hiddenPhoto(page)).toBeVisible();
    // From the monitor's top, not the viewport's: focusing the guess box can
    // scroll the page by a different amount each time.
    const frame = await page.locator("[data-monitor]").boundingBox();
    const box = await guessBox(page).boundingBox();
    return { guessY: box!.y - frame!.y };
  }

  const wide = await controlsFor(1600, 800);
  const tall = await controlsFor(800, 1600);
  expect(Math.abs(wide.guessY - tall.guessY)).toBeLessThanOrEqual(1);
});

test.describe("a round fits the window, so Home is always in view (#328)", () => {
  /** The page doesn't scroll, and Home (header and page) and `control` are fully on screen. */
  async function expectFits(page: Page, control: ReturnType<Page["getByRole"]>) {
    const { scrollHeight, innerHeight } = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(scrollHeight).toBeLessThanOrEqual(innerHeight);
    await expect(page.getByRole("navigation", { name: "Back" }).getByRole("link", { name: "Home" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("navigation", { name: "Site" })).toBeInViewport({ ratio: 1 });
    await expect(control).toBeInViewport({ ratio: 1 });
    // The footer's switches make way, and with no Pause switch on screen the sky holds still (WCAG 2.2.2).
    await expect(page.getByRole("button", { name: "Pause clouds" })).toBeHidden();
    const moving = await page.evaluate(() =>
      [...document.querySelectorAll(".sky-cloud")].filter((c) => getComputedStyle(c).animationPlayState !== "paused").length,
    );
    expect(moving).toBe(0);
  }

  test("before Start, while playing and once it's over, with the photo in view", async ({ page }) => {
    await page.goto("/play");
    await expect(startRoundButton(page)).toBeVisible({ timeout: 10_000 });
    await expectFits(page, startRoundButton(page));

    await startRound(page);
    await expect(hiddenPhoto(page)).toBeVisible();
    await expectFits(page, guessBox(page));
    await expect(hiddenPhoto(page)).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("progressbar", { name: "Time" })).toBeInViewport({ ratio: 1 });

    await guess(page, puzzleAt(0).answer);
    const next = page.getByRole("button", { name: /Next image|See results/ });
    await expectFits(page, next);
    await expect(page.getByRole("img", { name: "The photo, fully clear" })).toBeInViewport({ ratio: 1 });
  });

  // The worst case: a streak and a speed badge, with the photo revealed (review of #330).
  for (const [width, height] of [[390, 664], [360, 600], [320, 568]] as const) {
    test(`the photo keeps a minimum size through a streak, and never covers what's under it, at ${width}×${height}`, async ({ page }) => {
      test.skip(count < 3, "needs a streak");
      await page.setViewportSize({ width, height });
      await page.goto("/play");
      const sizes: number[] = [];
      const check = async (photo: ReturnType<Page["getByRole"]>, under: ReturnType<Page["locator"]>) => {
        await expect(photo).toBeVisible();
        const p = (await photo.boundingBox())!;
        const u = (await under.boundingBox())!;
        expect(p.height).toBeGreaterThanOrEqual(120);
        expect(p.width / p.height).toBeCloseTo(4 / 3, 1);
        expect(p.y + p.height).toBeLessThanOrEqual(u.y);
        return p.height;
      };
      for (let i = 0; i < 3; i++) {
        await startRound(page);
        sizes.push(await check(hiddenPhoto(page), page.getByRole("region", { name: "Your guess" })));
        await guess(page, puzzleAt(i).answer);
        const result = page.getByRole("region", { name: "Round result" });
        await check(page.getByRole("img", { name: "The photo, fully clear" }), result);
        // Whatever fits or scrolls, the way on can be reached.
        const next = result.getByRole("button", { name: i === 2 ? "See results" : "Next image" });
        await next.scrollIntoViewIfNeeded();
        await expect(next).toBeInViewport({ ratio: 1 });
        if (i > 0) await expect(page.getByText(`${i + 1} in a row`)).toBeVisible();
        if (i < 2) await next.click();
      }
      // The streak doesn't take room from the photo: every round's is the same size.
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    });
  }

  test("a window too short to fit a round (a phone held sideways) scrolls as usual instead", async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 390 });
    await page.goto("/play");
    await startRound(page);
    await expect(hiddenPhoto(page)).toBeVisible();
    const box = await page.locator("[data-photo-fit]").boundingBox();
    expect(box!.height).toBeGreaterThan(200); // full size, not squeezed into the window
    await expect(page.getByRole("button", { name: "Pause clouds" })).toBeVisible();
  });
});

// The in-app Animations switch (#183, #303) overrides the system's Reduce
// motion setting for the CSS motion too, not just the JS effects: Tailwind's
// motion-reduce: variant follows :root[data-reduced-motion].
test.describe("the Animations switch", () => {
  // The photo's red flash on a wrong guess fades only when motion is allowed
  // (usePrefersReducedMotion, which follows :root[data-reduced-motion] like the CSS does).
  const flash = (page: Page) => page.locator("[data-wrong-flash]");
  async function playWrongGuess(page: Page) {
    await page.goto("/play");
    await startRound(page);
    await guess(page, "definitely not the answer");
    await expect(status(page)).toContainText("(1 wrong guess)");
  }

  test("turned off, the round screen doesn't animate even when the system allows motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => window.localStorage.setItem("zoomout:motion", "off"));
    await playWrongGuess(page);
    await expect(page.locator("html")).toHaveAttribute("data-reduced-motion");
    await expect(flash(page)).not.toHaveClass(/transition-opacity/);
  });

  test("turned on, the round screen animates even when the system asks for reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => window.localStorage.setItem("zoomout:motion", "on"));
    await playWrongGuess(page);
    await expect(page.locator("html")).not.toHaveAttribute("data-reduced-motion");
    await expect(flash(page)).toHaveClass(/transition-opacity/);
  });

  test("left alone, it follows the system setting", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await playWrongGuess(page);
    await expect(page.locator("html")).toHaveAttribute("data-reduced-motion");
    await expect(flash(page)).not.toHaveClass(/transition-opacity/);
  });
});
