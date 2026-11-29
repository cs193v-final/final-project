import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { checkVisibleText } from "./helpers";

// The accessibility checks the e2e specs share (#49, #89, #233), so every
// screen is held to the same rules: axe-core's WCAG 2.2 A and AA rules, no
// text under 12 px (a11y.spec.ts), and text and control contrast measured on
// the rendered page (contrast.spec.ts). Not a spec: Playwright only runs
// `*.spec.ts`.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
const MIN_FONT_PX = 12;

export async function expectNoAxeViolations(page: Page, screen: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = violations.map(
    (v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.map((n) => n.target.join(" ")).join("\n    ")}`,
  );
  expect(summary, `axe found WCAG problems on ${screen}`).toEqual([]);
}

/** Every visible text smaller than MIN_FONT_PX, as `14px "text"`. */
export function tinyText(page: Page): Promise<string[]> {
  return checkVisibleText(
    page,
    (min: number) => (el: Element, text: string) => {
      const size = parseFloat(getComputedStyle(el).fontSize);
      return size < min ? `${size}px "${text.slice(0, 40)}"` : null;
    },
    MIN_FONT_PX,
  );
}

export async function checkScreen(page: Page, screen: string) {
  await expectNoAxeViolations(page, screen);
  expect(await tinyText(page), `text smaller than ${MIN_FONT_PX}px on ${screen}`).toEqual([]);
}

type Rgba = [number, number, number, number];
/** The color math both checks use, installed in the page as `window.__contrast`. */
type ColorTools = {
  /** Any CSS color (oklch, rgb, …) as sRGB 0–255 plus alpha 0–1. */
  toRgba: (color: string) => Rgba;
  /** WCAG contrast ratio between two opaque colors. */
  ratio: (a: number[], b: number[]) => number;
  /** The nearest opaque background at or above `start`, else the page's. */
  backgroundOf: (start: Element | null) => Rgba;
};
declare global {
  interface Window {
    __contrast: ColorTools;
  }
}

/**
 * Install `window.__contrast` in the page, so the text and the control checks
 * compute colors the one same way. Runs in the page, so it uses only browser
 * globals.
 */
async function installColorTools(page: Page): Promise<void> {
  await page.evaluate(() => {
    // Turn any CSS color into sRGB by painting one canvas pixel.
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const toRgba = (color: string): Rgba => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const luminance = (rgb: number[]) => {
      const channel = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * channel(rgb[0]!) + 0.7152 * channel(rgb[1]!) + 0.0722 * channel(rgb[2]!);
    };
    const ratio = (a: number[], b: number[]) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    const backgroundOf = (start: Element | null) => {
      for (let el = start; el; el = el.parentElement) {
        const color = toRgba(getComputedStyle(el).backgroundColor);
        if (color[3] > 0.99) return color;
      }
      return toRgba(getComputedStyle(document.documentElement).backgroundColor);
    };
    window.__contrast = { toRgba, ratio, backgroundOf };
  });
}

/** Every visible text on the page that fails AA, as "4.39:1 (needs 4.5) "skipped"". */
export async function contrastFailures(page: Page): Promise<string[]> {
  await installColorTools(page);
  return checkVisibleText(
    page,
    () => {
      const { toRgba, ratio, backgroundOf } = window.__contrast;
      return (el: Element, text: string) => {
        const style = getComputedStyle(el);
        const fg = toRgba(style.color);
        const bg = backgroundOf(el);
        const shown = [0, 1, 2].map((i) => fg[i]! * fg[3] + bg[i]! * (1 - fg[3])); // text opacity over its background
        const contrast = ratio(shown, bg);
        const size = parseFloat(style.fontSize);
        const needed = size >= 24 || (Number(style.fontWeight) >= 700 && size >= 18.66) ? 3 : 4.5;
        return contrast < needed ? `${contrast.toFixed(2)}:1 (needs ${needed}) "${text.slice(0, 40)}"` : null;
      };
    },
    undefined,
  );
}

/**
 * Every visible control whose look depends on a border or a background, but
 * that doesn't stand out 3:1 from what's behind it (WCAG 1.4.11 Non-text
 * Contrast): `"Zoom out" border 1.53:1`. Text-only controls (links, quiet
 * buttons) are named by their text, which the check above covers.
 */
export async function boundaryFailures(page: Page): Promise<string[]> {
  await installColorTools(page);
  return page.evaluate(() => {
    const { toRgba, ratio, backgroundOf } = window.__contrast;
    const failures: string[] = [];
    // `a` covers ButtonLink ("Start practice"); text-only links are skipped below.
    for (const el of document.querySelectorAll("a, button, input, select, textarea")) {
      if (!el.checkVisibility()) continue;
      const style = getComputedStyle(el);
      const behind = backgroundOf(el.parentElement);
      const own = toRgba(style.backgroundColor);
      const hasBorder = parseFloat(style.borderTopWidth) > 0 && toRgba(style.borderTopColor)[3] > 0;
      const hasFill = own[3] > 0.99 && ratio(own, behind) > 1.05;
      // A text-only button or link. A box with neither still fails: nothing shows where it is.
      if (!hasBorder && !hasFill && (el.tagName === "BUTTON" || el.tagName === "A")) continue;
      const best = Math.max(hasFill ? ratio(own, behind) : 1, hasBorder ? ratio(toRgba(style.borderTopColor), behind) : 1);
      const name = el.getAttribute("aria-label") ?? (el.textContent?.trim() || (el as HTMLInputElement).name || el.tagName.toLowerCase());
      if (best < 3) failures.push(`"${name.slice(0, 30)}" ${hasBorder ? "border" : "background"} ${best.toFixed(2)}:1`);
    }
    return failures;
  });
}

/** Every check at once: axe, text size, text contrast and control contrast. */
export async function checkScreenFully(page: Page, screen: string) {
  await checkScreen(page, screen);
  expect(await contrastFailures(page), `contrast on ${screen}`).toEqual([]);
  expect(await boundaryFailures(page), `control contrast on ${screen}`).toEqual([]);
}
