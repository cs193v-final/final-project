import type { ShareCard, ShareCardTone } from "@/game/share-card";

// Draws the daily's share card (#321) as a PNG in the browser and shares it.

/** A link preview's shape (1.91:1); it also fits a slide. */
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

// The Picture Island palette (globals.css), always the light one: the image
// leaves the site, so it doesn't follow the player's dark mode. Each tile's
// text colour has at least 4.5:1 on it.
const PLUM = "#27213f";
const LAVENDER = "#e4ddfa";
const PAPER = "#fffbec";
const BEVEL = "#776795";
const TILES: Record<ShareCardTone, { fill: string; ink: string }> = {
  green: { fill: "#c4e983", ink: PLUM },
  yellow: { fill: "#ffe27a", ink: PLUM },
  orange: { fill: "#ffb05c", ink: PLUM },
  red: { fill: "#ff9a8a", ink: PLUM },
  black: { fill: PLUM, ink: PAPER },
};

/** The page's own fonts (layout.tsx), already loaded by the result screen. */
export type CardFonts = { display: string; sans: string; mono: string };

const EDGE = 48; // page edge to the paper card
const PAD = 56; // card edge to its content
const GAP = 20; // between tiles
const MAX_TILE = 176;

export function drawShareCard(ctx: CanvasRenderingContext2D, card: ShareCard, fonts: CardFonts): void {
  ctx.fillStyle = LAVENDER;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  // The paper card on its bevel.
  const right = CARD_WIDTH - EDGE;
  const inner = { x: EDGE + PAD, width: CARD_WIDTH - 2 * (EDGE + PAD) };
  block(ctx, EDGE, EDGE, right - EDGE, CARD_HEIGHT - 2 * EDGE, 28, PAPER, BEVEL, 12);

  const text = (value: string, x: number, y: number, font: string, align: CanvasTextAlign = "left", maxWidth = inner.width, fill = PLUM) => {
    ctx.font = font;
    ctx.fillStyle = fill;
    ctx.textAlign = align;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(value, x, y, maxWidth); // squeezed, never cut off
  };

  text(card.title, inner.x, 152, `800 60px ${fonts.display}`);
  text(card.subtitle, inner.x, 206, `500 34px ${fonts.sans}`);

  const count = card.tiles.length;
  const size = count === 0 ? 0 : Math.min(MAX_TILE, (inner.width - GAP * (count - 1)) / count);
  card.tiles.forEach((tile, i) => {
    const x = inner.x + i * (size + GAP);
    const { fill, ink } = TILES[tile.tone];
    block(ctx, x, 244, size, 148, 18, fill, BEVEL, 6);
    text(tile.label, x + size / 2, 244 + 88, `700 36px ${fonts.mono}`, "center", size - 16, ink);
  });

  text(card.total, inner.x, 504, `800 92px ${fonts.display}`, "left", 420);
  ctx.font = `800 92px ${fonts.display}`;
  const totalWidth = Math.min(420, ctx.measureText(card.total).width);
  text(card.outOf, inner.x + totalWidth + 24, 504, `500 34px ${fonts.sans}`, "left", inner.width - totalWidth - 24);
  const foot = inner.width / 2 - 12;
  if (card.versusAi !== null) text(card.versusAi, inner.x, 556, `600 28px ${fonts.sans}`, "left", foot);
  if (card.link !== null) text(card.link, inner.x + inner.width, 556, `500 28px ${fonts.sans}`, "right", foot);
}

/** A rounded block with a solid base under it, like the site's cards. */
function block(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number, fill: string, base: string, drop: number) {
  for (const [color, top] of [
    [base, y + drop],
    [fill, y],
  ] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, top, w, h, radius);
    ctx.fill();
  }
}

function pageFonts(): CardFonts {
  const style = getComputedStyle(document.documentElement);
  const font = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    display: font("--font-open-sans", "sans-serif"),
    sans: font("--font-geist-sans", "sans-serif"),
    mono: font("--font-geist-mono", "monospace"),
  };
}

/** "squint-daily-nov-17.png" */
export function cardFileName(card: ShareCard): string {
  const day = card.subtitle.split(" · ")[0] ?? "";
  return `${`${card.title} ${day}`.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}.png`;
}

/**
 * The card as a PNG file. Made in one go (`toDataURL`, not `toBlob`): the
 * share sheet must open during the click, and Safari refuses it after a wait.
 * Throws if this browser can't draw it.
 */
function cardFile(card: ShareCard): File {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("shareCardImage: this browser can't draw on a canvas");
  drawShareCard(ctx, card, pageFonts());
  const bytes = atob(canvas.toDataURL("image/png").split(",")[1] ?? "");
  if (bytes === "") throw new Error("shareCardImage: the canvas gave no image");
  return new File([Uint8Array.from(bytes, (c) => c.charCodeAt(0))], cardFileName(card), { type: "image/png" });
}

/**
 * Shares the card with the native share sheet where it takes files (phones),
 * with the text; else downloads it. A sheet that refuses also downloads;
 * closing the sheet (AbortError) is passed on, not a failure.
 */
export async function shareCardImage(card: ShareCard, text: string): Promise<"shared" | "saved"> {
  const file = cardFile(card);
  const data = { files: [file], text };
  if (typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare(data)) {
    try {
      await navigator.share(data);
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  // Not right away: some browsers start the download after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "saved";
}
