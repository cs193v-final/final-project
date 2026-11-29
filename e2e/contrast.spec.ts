import { expect, test } from "@playwright/test";
import { boundaryFailures, contrastFailures } from "./a11y-checks";
import { finishPractice } from "./helpers";

// Text contrast, WCAG 2.2 AA (1.4.3), on every screen of the practice flow, in
// light and dark mode (#89). Checks the colors Chromium actually renders: each
// visible text's color against the nearest opaque background behind it.
// Needs 4.5:1, or 3:1 for large text (24 px, or bold 18.66 px).

for (const colorScheme of ["light", "dark"] as const) {
  test(`text and controls meet WCAG AA contrast on home, play and the final score (${colorScheme} mode)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });

    await page.goto("/");
    expect(await contrastFailures(page), "home").toEqual([]);
    expect(await boundaryFailures(page), "home controls").toEqual([]);

    await page.getByRole("link", { name: "Start practice" }).click();
    await expect(page.getByRole("button", { name: "Zoom out" })).toBeVisible();
    expect(await contrastFailures(page), "play").toEqual([]);
    // The guess box, Guess and Zoom out are outlined or filled: 3:1 against the page (1.4.11).
    expect(await boundaryFailures(page), "play controls").toEqual([]);

    // Skip every image to reach the final score, with "skipped" on every row.
    await finishPractice(page);
    expect(await contrastFailures(page), "final score").toEqual([]);
    expect(await boundaryFailures(page), "final score controls").toEqual([]);
  });
}
