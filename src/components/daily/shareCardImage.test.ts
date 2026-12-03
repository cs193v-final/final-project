// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShareCard } from "@/game/share-card";
import { CARD_HEIGHT, CARD_WIDTH, cardFileName, shareCardImage } from "./shareCardImage";

// Spec for drawing and sharing the card (#321). jsdom has no canvas, so a fake
// context records what's drawn.

const CARD: ShareCard = {
  title: "Squint daily",
  subtitle: "Nov 17 · Fruit",
  tiles: [
    { tone: "green", label: "2.0 s" },
    { tone: "black", label: "Missed" },
  ],
  total: "8479",
  outOf: "out of 20000",
  versusAi: "You beat the AI on 1 of 2.",
  link: "example.com/daily",
};

let drawn: { text: string; x: number; y: number }[];
let tiles: { x: number; y: number; w: number; h: number }[];
let drawImage: ReturnType<typeof vi.fn>;
let click: ReturnType<typeof vi.spyOn>;
let saved: { name: string; href: string }[];

beforeEach(() => {
  drawn = [];
  tiles = [];
  saved = [];
  drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect() {},
    beginPath() {},
    fill() {},
    roundRect: (x: number, y: number, w: number, h: number) => void tiles.push({ x, y, w, h }),
    fillText: (text: string, x: number, y: number) => void drawn.push({ text, x, y }),
    measureText: () => ({ width: 200 }),
    drawImage,
  } as unknown as RenderingContext);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(`data:image/png;base64,${btoa("png bytes")}`);
  click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, href: this.href });
  });
  URL.createObjectURL = vi.fn(() => "blob:card");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "canShare");
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

function shareSheet(share: () => Promise<void>, files = true) {
  const fn = vi.fn<(data: ShareData) => Promise<void>>(share);
  Object.defineProperty(navigator, "share", { configurable: true, value: fn });
  Object.defineProperty(navigator, "canShare", { configurable: true, value: () => files });
  return fn;
}

describe("the card's image", () => {
  it("shows the card's words and nothing else: no photo is ever drawn", async () => {
    await shareCardImage(CARD, "text");
    expect(drawn.map((d) => d.text).sort()).toEqual(
      [CARD.title, CARD.subtitle, "2.0 s", "Missed", CARD.total, CARD.outOf, CARD.versusAi, CARD.link].sort(),
    );
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("leaves out the AI line and link when there are none", async () => {
    await shareCardImage({ ...CARD, versusAi: null, link: null }, "text");
    expect(drawn).toHaveLength(6);
  });

  it.each([1, 5, 12])("keeps %i tiles inside the image", async (count) => {
    await shareCardImage({ ...CARD, tiles: Array.from({ length: count }, () => ({ tone: "red" as const, label: "9.9 s" })) }, "text");
    expect(tiles).toHaveLength(2 * (count + 1)); // the card and each tile, with their bases
    for (const t of tiles) {
      expect(t.w).toBeGreaterThan(0);
      expect(t.x + t.w).toBeLessThanOrEqual(CARD_WIDTH);
      expect(t.y + t.h).toBeLessThanOrEqual(CARD_HEIGHT);
    }
  });

  it("is named after the day", () => {
    expect(cardFileName(CARD)).toBe("squint-daily-nov-17.png");
  });
});

describe("sharing it", () => {
  it("gives the PNG and the text to a share sheet that takes files (phones)", async () => {
    const share = shareSheet(async () => {});
    expect(await shareCardImage(CARD, "the text")).toBe("shared");
    const data = share.mock.calls[0]![0];
    expect(data.text).toBe("the text");
    expect(data.files!.map((f) => [f.name, f.type])).toEqual([["squint-daily-nov-17.png", "image/png"]]);
    expect(click).not.toHaveBeenCalled();
  });

  it("opens the share sheet during the click, before any wait (Safari refuses it later)", () => {
    const share = shareSheet(async () => {});
    void shareCardImage(CARD, "text");
    expect(share).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["there's no share sheet (desktop)", () => undefined],
    ["the share sheet doesn't take files", () => shareSheet(async () => {}, false)],
    ["the share sheet refuses", () => shareSheet(async () => Promise.reject(new DOMException("no", "NotAllowedError")))],
  ])("downloads the PNG when %s", async (_name, arrange) => {
    arrange();
    expect(await shareCardImage(CARD, "text")).toBe("saved");
    expect(saved).toEqual([{ name: "squint-daily-nov-17.png", href: "blob:card" }]);
  });

  it("frees the download later, not before the browser has read it", async () => {
    vi.useFakeTimers();
    await shareCardImage(CARD, "text");
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:card");
  });

  it("passes on a closed share sheet, and downloads nothing", async () => {
    shareSheet(async () => Promise.reject(new DOMException("closed", "AbortError")));
    await expect(shareCardImage(CARD, "text")).rejects.toThrow("closed");
    expect(click).not.toHaveBeenCalled();
  });

  it("fails when the browser can't draw, so the caller shares the text", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    await expect(shareCardImage(CARD, "text")).rejects.toThrow("can't draw");
  });
});
