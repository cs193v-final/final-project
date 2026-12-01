// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DailyIntro } from "@/game/daily";
import { fakeAnimate, fakeMotionSetting, removeFakeAnimate } from "@/test/fakeMotion";
import type { DailyStats } from "@/game/daily-result";
import { TIMED_SCORING_CONFIG } from "@/game/scoring-config";
import type { GameView, RoundResult } from "@/game/types";
import { DailyResult } from "./DailyResult";

// Spec for the daily result panel (#58, Joseph's choices): a countdown to the
// next challenge, a spoiler-free Share button, Home, and per-image stats
// ("better than X% of players") below.

const INTRO: DailyIntro = { date: "2026-11-17", pack: { theme: "Fruit", puzzleCount: 2 } };
const round = (puzzleId: string, outcome: RoundResult["outcome"], seconds: number, points: number): RoundResult => ({
  puzzleId,
  outcome,
  seconds,
  wrongGuesses: 0,
  points,
});
const VIEW: GameView = {
  gameId: "g1",
  revision: 4,
  pack: { id: "pk", kind: "daily", title: "Fruit", theme: "Fruit" },
  round: null,
  results: [round("pz-1", "correct", 2, 8479), round("pz-2", "timedOut", 30, 0)],
  total: 8479,
  finished: true,
  scoring: TIMED_SCORING_CONFIG,
};
const STATS: DailyStats = {
  rounds: [
    { position: 1, others: 4, beaten: 3 },
    { position: 2, others: 4, beaten: 0 },
  ],
  others: 4,
  beatenTotal: 2,
};
// 8:46 pm PST on Nov 17 (the day played), so the next daily is in 3h 14m.
const EVENING = () => new Date("2026-11-18T04:46:00Z");

function setup(props: Partial<Parameters<typeof DailyResult>[0]> = {}) {
  const share = vi.fn<(text: string) => Promise<"shared" | "copied">>(async () => "copied");
  const loadStats = vi.fn(async () => STATS);
  render(<DailyResult intro={INTRO} view={VIEW} loadStats={loadStats} now={EVENING} share={share} {...props} />);
  return { share, loadStats, user: userEvent.setup() };
}

describe("DailyResult", () => {
  it("counts down to the next challenge", async () => {
    setup();
    expect(await screen.findByText("3h 14m")).toBeInTheDocument();
    expect(screen.getByText(/The next one starts in/u)).toBeInTheDocument();
  });

  it("shares a text with one square per image and the score, and no answers", async () => {
    const { share, user } = setup();
    await user.click(screen.getByRole("button", { name: "Share result" }));
    const text = share.mock.calls[0]![0];
    expect(text).toMatch(/^Squint daily · Nov 17 · Fruit\n🟩⬛ 8479\/20000\nhttp:\/\/localhost(:\d+)?\/daily$/u);
    expect(text).not.toMatch(/pz-|Kiwi|Lychee/u);
    expect(screen.getByRole("status")).toHaveTextContent("Copied to the clipboard, with no answers in it.");
  });

  it("says so when the phone's share sheet was used", async () => {
    const { user } = setup({ share: vi.fn(async () => "shared" as const) });
    await user.click(screen.getByRole("button", { name: "Share result" }));
    expect(screen.getByRole("status")).toHaveTextContent("Shared.");
  });

  it("shows the text to copy by hand when sharing fails", async () => {
    const { user } = setup({ share: vi.fn(async () => Promise.reject(new Error("denied"))) });
    await user.click(screen.getByRole("button", { name: "Share result" }));
    expect(screen.getByRole("status")).toHaveTextContent("Couldn't share. Copy this instead:");
    expect((screen.getByRole("textbox", { name: "Your result to copy" }) as HTMLTextAreaElement).value).toContain("🟩⬛ 8479/20000");
  });

  it("treats closing the share sheet as nothing, not an error", async () => {
    const { user } = setup({ share: vi.fn(async () => Promise.reject(new DOMException("closed", "AbortError"))) });
    await user.click(screen.getByRole("button", { name: "Share result" }));
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("links home", () => {
    setup();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Leaderboard" })).toHaveAttribute("href", "/leaderboard"); // #62
  });

  it("shows how the player did on each image against everyone who finished", async () => {
    const { loadStats } = setup();
    expect(await screen.findByText(/Overall you did better than/u)).toHaveTextContent(
      "Overall you did better than 50% of the 4 other players who finished today.",
    );
    const items = within(screen.getByRole("region", { name: "How you did on each image" })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Image 1Better than 75% of players", "Image 2Better than 0% of players"]);
    expect(loadStats).toHaveBeenCalledTimes(1);
  });

  it("tells the first finisher there's no one to compare with yet", async () => {
    setup({ loadStats: vi.fn(async () => ({ rounds: [], others: 0, beatenTotal: 0 })) });
    expect(await screen.findByText(/You're the first to finish today/u)).toBeInTheDocument();
  });

  it("says stats aren't available when they can't be loaded, instead of breaking the result", async () => {
    setup({ loadStats: vi.fn(async () => Promise.reject(new Error("offline"))) });
    expect(await screen.findByText("Stats aren't available right now.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share result" })).toBeInTheDocument();
  });

  it("asks for the stats of the day that was played", async () => {
    const { loadStats } = setup();
    await screen.findByText(/Overall you did better than/u);
    expect(loadStats).toHaveBeenCalledWith("2026-11-17");
  });

  it("says a new challenge is ready once the next daily has started, with a link to it (page left open past midnight)", async () => {
    // Darian's case: the Nov 17 daily, and it's now 00:00:30 PST on Nov 18.
    setup({ now: () => new Date("2026-11-18T08:00:30Z") });
    expect(await screen.findByText(/A new challenge is ready\./u)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Play it" })).toHaveAttribute("href", "/daily");
    expect(screen.queryByText(/The next one starts in/u)).not.toBeInTheDocument();
  });

  it("scores the share text against the game's own scoring, not the default", async () => {
    // A pack scored out of 5,000 a round, with a 10 s clear time: 2 s is then a fifth of it (yellow).
    const own = { ...VIEW, scoring: { ...TIMED_SCORING_CONFIG, maxPoints: 5_000, revealSeconds: 10, limitSeconds: 12 }, total: 50 };
    const { share, user } = setup({ view: own });
    await user.click(screen.getByRole("button", { name: "Share result" }));
    expect(share.mock.calls[0]![0]).toContain("🟨⬛ 50/10000");
  });

  it("falls back to the clipboard when the share sheet refuses (default share)", async () => {
    const user = userEvent.setup(); // first: it installs its own clipboard, which we replace
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "share", { configurable: true, value: vi.fn(async () => Promise.reject(new DOMException("no", "NotAllowedError"))) });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<DailyResult intro={INTRO} view={VIEW} loadStats={vi.fn(async () => STATS)} now={EVENING} />);
    await user.click(screen.getByRole("button", { name: "Share result" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("🟩⬛ 8479/20000"));
    expect(screen.getByRole("status")).toHaveTextContent("Copied to the clipboard");
    Reflect.deleteProperty(navigator, "share");
  });

  it("doesn't restart its clock when given a new time function every render", async () => {
    const setInterval = vi.spyOn(window, "setInterval");
    const { rerender } = render(
      <DailyResult intro={INTRO} view={VIEW} loadStats={vi.fn(async () => STATS)} now={() => new Date("2026-11-18T04:46:00Z")} />,
    );
    await screen.findByText("3h 14m");
    const started = setInterval.mock.calls.length;
    for (let i = 0; i < 3; i++) {
      rerender(<DailyResult intro={INTRO} view={VIEW} loadStats={vi.fn(async () => STATS)} now={() => new Date("2026-11-18T04:46:00Z")} />);
    }
    expect(setInterval.mock.calls.length).toBe(started);
    setInterval.mockRestore();
  });
});

describe("DailyResult image card (#321)", () => {
  const press = async (props: Partial<Parameters<typeof DailyResult>[0]>) => {
    const all = setup({ view: { ...VIEW, answers: ["Kiwi", "Lychee"] }, ...props });
    await all.user.click(screen.getByRole("button", { name: "Share image" }));
    return all;
  };

  it("shares a card of the result with no answers, puzzle ids or photos, and the text with it", async () => {
    const shareImage = vi.fn<NonNullable<Parameters<typeof DailyResult>[0]["shareImage"]>>(async () => "saved");
    await press({ shareImage });
    const [card, text] = shareImage.mock.calls[0]!;
    expect(card.tiles).toEqual([
      { tone: "green", label: "2.0 s" },
      { tone: "black", label: "Missed" },
    ]);
    expect(card.total).toBe("8479");
    expect(JSON.stringify([card, text])).not.toMatch(/Kiwi|Lychee|pz-|\/img\//u);
    expect(text).toContain("🟩⬛ 8479/20000");
    expect(screen.getByRole("status")).toHaveTextContent("Saved the image, with no answers or photos in it.");
  });

  it("adds how the game went against the AI once the server sends it (#278)", async () => {
    const shareImage = vi.fn<NonNullable<Parameters<typeof DailyResult>[0]["shareImage"]>>(async () => "shared");
    await press({ shareImage, view: { ...VIEW, beatAi: { beaten: 1, played: 2 } } });
    expect(shareImage.mock.calls[0]![0].versusAi).toBe("You beat the AI on 1 of 2.");
    expect(screen.getByRole("status")).toHaveTextContent("Shared.");
  });

  it("falls back to the text share when the image can't be made or shared", async () => {
    const { share } = await press({ shareImage: vi.fn(async () => Promise.reject(new Error("no canvas"))) });
    expect(share).toHaveBeenCalledWith(expect.stringContaining("🟩⬛ 8479/20000"));
    expect(screen.getByRole("status")).toHaveTextContent("Copied to the clipboard, with no answers in it.");
  });

  it("treats closing the share sheet as nothing: no text share after it", async () => {
    const { share } = await press({ shareImage: vi.fn(async () => Promise.reject(new DOMException("closed", "AbortError"))) });
    expect(share).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });
});

describe("DailyResult look (#183)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows a Next daily tile with the countdown, and the full sentence for screen readers", async () => {
    const { container } = render(
      <DailyResult intro={INTRO} view={VIEW} loadStats={vi.fn(async () => STATS)} now={EVENING} share={vi.fn()} />,
    );
    const tile = container.querySelector<HTMLElement>("[data-next-daily]")!;
    expect(within(tile).getByText("Next daily")).toBeInTheDocument();
    expect(await within(tile).findByText("3h 14m")).toBeInTheDocument();
    expect(tile).toHaveTextContent("The next one starts in 3h 14m.");
    await screen.findByText(/Overall you did better than/u);
  });

  it("shows the overall figure big, at its final value straight away with reduced motion, hidden from screen readers", async () => {
    fakeMotionSetting(true);
    setup();
    await screen.findByText(/Overall you did better than/u);
    const figure = document.querySelector("[data-overall-count]")!;
    expect(figure).toHaveTextContent("50%");
    expect(figure.closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("draws a bar per compared image, as wide as its figure, hidden from screen readers", async () => {
    setup();
    await screen.findByText(/Overall you did better than/u);
    const bars = Array.from(document.querySelectorAll<HTMLElement>("[data-stat-bar]"));
    expect(bars).toHaveLength(2);
    expect(bars.map((b) => (b.firstElementChild as HTMLElement).style.width)).toEqual(["75%", "0%"]);
    for (const bar of bars) expect(bar).toHaveAttribute("aria-hidden", "true");
  });

  it("brings the rows in one after another by moving them, never fading text", async () => {
    fakeMotionSetting(false);
    const animate = fakeAnimate();
    setup();
    await screen.findByText(/Overall you did better than/u);
    expect(animate).toHaveBeenCalledTimes(2);
    const calls = animate.mock.calls as unknown as [Keyframe[], KeyframeAnimationOptions][];
    expect(calls.map(([, options]) => options.delay)).toEqual([0, 70]);
    for (const [frames] of calls) for (const frame of frames) expect(frame).not.toHaveProperty("opacity");
    removeFakeAnimate();
  });
});

describe("DailyResult streak (#63)", () => {
  it("shows the player's streak with today counted, before the buttons", async () => {
    setup({ streak: { current: 3, longest: 5, playedToday: true } });
    const note = screen.getByRole("region", { name: "Daily streak" });
    expect(note).toHaveTextContent("Daily streak: 3 days. Come back tomorrow to make it 4. Your best is 5 days.");
    // Above Share, so it's seen without scrolling past the stats.
    const share = screen.getByRole("button", { name: "Share result" });
    expect(note.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await screen.findByText(/Overall you did better than/u);
  });

  it("asks a logged-out player to log in for a streak", async () => {
    setup({ streak: null });
    expect(screen.queryByRole("region", { name: "Daily streak" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login?next=%2Fdaily");
    await screen.findByText(/Overall you did better than/u);
  });

  it("leaves the streak out when it couldn't be loaded", async () => {
    setup();
    expect(screen.queryByRole("region", { name: "Daily streak" })).not.toBeInTheDocument();
    expect(screen.queryByText(/daily streak/iu)).not.toBeInTheDocument();
    await screen.findByText(/Overall you did better than/u);
  });
});
