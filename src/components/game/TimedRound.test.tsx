// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEffect, frameSize } from "@/game/effects";
import { howToPlay } from "@/game/how-to-play";
import { scoreAt } from "@/game/scoring";
import { formatPoints } from "@/game/round-clock";
import type { TimedScoringConfig } from "@/game/types";
import { deferredPhoto, fakeCanvas, removeFakeCanvas, sameFrame, testPhoto } from "@/test/fakeCanvas";
import { fakeAnimate, fakeMotionSetting, removeFakeAnimate } from "@/test/fakeMotion";
import { PHOTO_QUIET_MS, PHOTO_SLOW_MS } from "./photo-preload";
import { TimedRound, type TimedRoundProps } from "./TimedRound";

// Spec for the timed round screen (#256). Points come from scoreAt and the
// config, not hard-coded, so playtest tweaks don't break these tests.

const SCORING: TimedScoringConfig = { maxPoints: 10_000, minPoints: 100, revealSeconds: 25, limitSeconds: 30, curve: 2 };

function props(overrides: Partial<TimedRoundProps> = {}): TimedRoundProps {
  return {
    phase: "playing",
    imageSrc: "/img/test.webp",
    effect: "pixelate",
    focus: { x: 0.5, y: 0.5 },
    elapsedSeconds: 0,
    scoring: SCORING,
    wrongGuesses: 0,
    isLastRound: false,
    onStart: vi.fn(),
    onGuess: vi.fn(),
    onNext: vi.fn(),
    onTimeUp: vi.fn(),
    ...overrides,
  };
}

const livePoints = () => document.querySelector("[data-live-points]")!.textContent;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
/** Let the photo decode: the fake resolves at once, a few promises deep (setTimeout is faked here). */
const decoded = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
// fireEvent, not user-event: Testing Library's async helpers wait on a real
// setTimeout, which hangs under fake timers.
function typeGuess(text: string) {
  const box = screen.getByRole("textbox", { name: "What is it?" });
  fireEvent.change(box, { target: { value: text } });
  fireEvent.submit(box.closest("form")!);
  return box;
}

beforeEach(() => {
  // Only the clock the screen uses.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  // jsdom can't decode photos; by default the round's photo is still loading.
  fakeCanvas({ "/img/test.webp": "pending" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  removeFakeAnimate();
  removeFakeCanvas();
});

describe("before the round starts", () => {
  it("offers Start round, and shows no photo or guess box yet", () => {
    const onStart = vi.fn();
    render(<TimedRound {...props({ phase: "ready", imageSrc: null, onStart })} />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "What is it?" })).not.toBeInTheDocument();
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
    expect(screen.getByText(/starts at 10,000/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start round" }));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("ignores Start round while the start is on its way", () => {
    const onStart = vi.fn();
    render(<TimedRound {...props({ phase: "ready", imageSrc: null, pending: true, onStart })} />);
    fireEvent.click(screen.getByRole("button", { name: "Start round" }));
    expect(onStart).not.toHaveBeenCalled();
  });

  it("with showRules (the first round, #282), lists the clear time, the limit and free wrong guesses from the config", () => {
    // Not the default config: the numbers on screen come from the game's own scoring.
    const scoring: TimedScoringConfig = { maxPoints: 5_000, minPoints: 50, revealSeconds: 9, limitSeconds: 14, curve: 2 };
    render(<TimedRound {...props({ phase: "ready", imageSrc: null, scoring, showRules: true })} />);
    const rules = screen.getByRole("region", { name: "How to play" });
    const items = within(rules).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([...howToPlay(scoring)]);
    expect(rules).toHaveTextContent("Once the photo is clear (9 seconds)");
    expect(rules).toHaveTextContent("After 14 seconds the round ends with 0. Wrong guesses cost nothing.");
    expect(rules).toHaveTextContent("a correct guess scores 5,000 points");
    // Start round is still the screen's main action.
    expect(screen.getByRole("button", { name: "Start round" })).toHaveFocus();
  });

  it("without showRules (later rounds), doesn't repeat the rules, only the one-line reminder", () => {
    render(<TimedRound {...props({ phase: "ready", imageSrc: null })} />);
    expect(screen.queryByRole("region", { name: "How to play" })).not.toBeInTheDocument();
    expect(screen.getByText(/starts at 10,000/)).toBeInTheDocument();
  });

  it("shows the rules only before the start, not once the round is playing", () => {
    render(<TimedRound {...props({ phase: "playing", showRules: true })} />);
    expect(screen.queryByRole("region", { name: "How to play" })).not.toBeInTheDocument();
  });

  it("doesn't count time spent on the Start screen once the round starts", () => {
    const { rerender } = render(<TimedRound {...props({ phase: "ready", imageSrc: null })} />);
    advance(10_000);
    rerender(<TimedRound {...props({ phase: "playing", elapsedSeconds: 0 })} />);
    advance(100);
    expect(livePoints()).toBe(formatPoints(scoreAt(0.1, SCORING)));
  });
});

describe("the photo loads before Start round (#279)", () => {
  const start = () => screen.getByRole("button", { name: "Start round" });
  const status = () => screen.getByRole("status");

  it("a press of Start round before the photo is in waits for it, then starts the round; the photo isn't shown meanwhile", async () => {
    const slow = deferredPhoto();
    fakeCanvas({ "/img/slow.webp": slow.photo });
    const onStart = vi.fn();
    render(<TimedRound {...props({ phase: "ready", imageSrc: "/img/slow.webp", onStart })} />);
    expect(start()).toHaveFocus();
    // Nothing said for a photo that may be about to decode. Truly empty, so it takes no space (#328).
    expect(status()).toBeEmptyDOMElement();
    advance(PHOTO_QUIET_MS);
    expect(status()).toHaveTextContent("Loading the photo…");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    fireEvent.click(start());
    expect(onStart).not.toHaveBeenCalled(); // the clock can't start before the photo can be drawn
    expect(start()).toHaveAttribute("aria-disabled", "true");
    expect(start()).toHaveFocus();
    expect(status()).toHaveTextContent("Loading the photo… The round starts as soon as it's in.");
    fireEvent.click(start());

    slow.load();
    await decoded();
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("starts at once once the photo is in, which isn't shown until the round starts", async () => {
    fakeCanvas({ "/img/test.webp": testPhoto() });
    const onStart = vi.fn();
    render(<TimedRound {...props({ phase: "ready", onStart })} />);
    await decoded();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(status()).toBeEmptyDOMElement();
    fireEvent.click(start());
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("says when the photo didn't load, and Try again loads it", async () => {
    fakeCanvas({ "/img/test.webp": "fail" });
    render(<TimedRound {...props({ phase: "ready" })} />);
    await decoded();
    expect(status()).toHaveTextContent("The photo didn't load. Check your connection and try again.");
    expect(start()).toHaveAttribute("aria-disabled", "true");

    fakeCanvas({ "/img/test.webp": testPhoto() });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await decoded();
    expect(start()).toHaveAttribute("aria-disabled", "false");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it(`starts a waiting round anyway once the photo has taken ${PHOTO_SLOW_MS / 1000} s, and says the clock will run`, () => {
    const onStart = vi.fn();
    render(<TimedRound {...props({ phase: "ready", onStart })} />); // "/img/test.webp" never finishes loading here
    fireEvent.click(start());
    advance(PHOTO_SLOW_MS - 1);
    expect(onStart).not.toHaveBeenCalled();
    advance(1);
    expect(onStart).toHaveBeenCalledOnce();
    expect(status()).toHaveTextContent(/still loading.*start anyway.*clock runs/);
  });

  it("draws the first frame from the photo already loaded on the ready screen, without loading it again", async () => {
    fakeCanvas({ "/img/test.webp": testPhoto() });
    const decode = vi.spyOn(HTMLImageElement.prototype, "decode");
    const { rerender } = render(<TimedRound {...props({ phase: "ready" })} />);
    await decoded();
    rerender(<TimedRound {...props({ phase: "playing", elapsedSeconds: 0 })} />);
    await decoded();
    expect(screen.getByRole("img", { name: "The photo to guess, still hidden" })).toBeInTheDocument();
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("has nothing to wait for without a photo", () => {
    render(<TimedRound {...props({ phase: "ready", imageSrc: null })} />);
    expect(start()).toHaveAttribute("aria-disabled", "false");
  });
});

describe("while the clock runs", () => {
  it("loads the photo and starts a score that drains with time", () => {
    render(<TimedRound {...props()} />);
    expect(screen.getByText("Loading the photo…")).toBeInTheDocument();
    expect(livePoints()).toBe("10,000");
    advance(12_500);
    expect(livePoints()).toBe(formatPoints(scoreAt(12.5, SCORING)));
  });

  it("counts on from the server's elapsed time (a resumed round)", () => {
    render(<TimedRound {...props({ elapsedSeconds: 20 })} />);
    advance(1_000);
    expect(livePoints()).toBe(formatPoints(scoreAt(21, SCORING)));
  });

  it("re-anchors to each new reading from the server instead of adding them up", () => {
    const { rerender } = render(<TimedRound {...props({ elapsedSeconds: 0 })} />);
    advance(5_000);
    // A wrong guess came back, saying 5.2 s had passed on the server.
    rerender(<TimedRound {...props({ elapsedSeconds: 5.2, wrongGuesses: 1, lastWrongGuess: "zebra" })} />);
    advance(1_000);
    expect(livePoints()).toBe(formatPoints(scoreAt(6.2, SCORING)));
  });

  it("has a timer bar with the seconds so far, out of the limit", () => {
    render(<TimedRound {...props()} />);
    advance(7_400);
    const bar = screen.getByRole("progressbar", { name: "Time" });
    expect(bar).toHaveAttribute("aria-valuenow", "7");
    expect(bar).toHaveAttribute("aria-valuemax", String(SCORING.limitSeconds));
    expect(bar).toHaveAttribute("aria-valuetext", `7 of ${SCORING.limitSeconds} seconds`);
  });

  it("marks where the photo becomes clear on the timer bar", () => {
    render(<TimedRound {...props()} />);
    const mark = document.querySelector<HTMLElement>("[data-clear-mark]")!;
    expect(parseFloat(mark.style.left)).toBeCloseTo((SCORING.revealSeconds / SCORING.limitSeconds) * 100, 3);
  });

  it("hides the photo with its effect at the clock's progress, with its focus and seed, clear at the clear time", async () => {
    // The AI solver draws the same frames (#257), so its time is for what the player sees.
    const photo = testPhoto();
    const fake = fakeCanvas({ "/img/test.webp": photo });
    const round = { effect: "tiles", focus: { x: 0.3, y: 0.6 }, seed: "pz-test" } as const;
    const draw = createEffect(round.effect, photo, { focus: round.focus, seed: round.seed, size: frameSize(photo.width, photo.height) });

    const { rerender } = render(<TimedRound {...props({ ...round, elapsedSeconds: SCORING.revealSeconds / 2 })} />);
    await decoded();
    const canvas = screen.getByRole("img", { name: "The photo to guess, still hidden" });
    expect(sameFrame(fake.lastFrame(canvas), draw(0.5))).toBe(true);

    rerender(<TimedRound {...props({ ...round, elapsedSeconds: SCORING.revealSeconds })} />);
    advance(1_000); // the next frame may wait while the page is left free (EffectCanvas)
    expect(sameFrame(fake.lastFrame(canvas), draw(1))).toBe(true);
    expect(livePoints()).toBe(formatPoints(SCORING.minPoints));
  });

  it("with reduced motion, moves the photo on in whole-second steps; the score stays smooth (#281)", async () => {
    fakeMotionSetting(true);
    const photo = testPhoto();
    const fake = fakeCanvas({ "/img/test.webp": photo });
    const round = { effect: "swirl", focus: { x: 0.5, y: 0.5 }, seed: "pz-test" } as const;
    const draw = createEffect(round.effect, photo, { focus: round.focus, seed: round.seed, size: frameSize(photo.width, photo.height) });

    render(<TimedRound {...props({ ...round, elapsedSeconds: 12.7 })} />);
    await decoded();
    const canvas = screen.getByRole("img", { name: "The photo to guess, still hidden" });
    expect(sameFrame(fake.lastFrame(canvas), draw(12 / SCORING.revealSeconds))).toBe(true);
    expect(livePoints()).toBe(formatPoints(scoreAt(12.7, SCORING)));
  });

  it("tells screen readers the points and seconds left when asked, without announcing every tick", () => {
    render(<TimedRound {...props()} />);
    const timer = screen.getByRole("timer", { name: "Points if you guess now" });
    expect(timer).not.toHaveAttribute("aria-live");
    expect(within(timer).getByText(`10,000 points, ${SCORING.limitSeconds} seconds left`)).toBeInTheDocument();
  });
});

describe("guessing", () => {
  it("sends a guess and clears the box", () => {
    const onGuess = vi.fn();
    render(<TimedRound {...props({ onGuess })} />);
    const box = typeGuess("giraffe");
    expect(onGuess).toHaveBeenCalledWith("giraffe");
    expect(box).toHaveValue("");
  });

  it("doesn't send a blank guess, and says why", () => {
    const onGuess = vi.fn();
    render(<TimedRound {...props({ onGuess })} />);
    typeGuess("   ");
    expect(onGuess).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Type a guess first.");
  });

  it("says Not it after a wrong guess, with a count so repeats are announced", () => {
    const { rerender } = render(<TimedRound {...props()} />);
    rerender(<TimedRound {...props({ wrongGuesses: 1, lastWrongGuess: "zebra" })} />);
    expect(screen.getByRole("status")).toHaveTextContent("Not it: “zebra” (1 wrong guess)");
    rerender(<TimedRound {...props({ wrongGuesses: 2, lastWrongGuess: "zebra" })} />);
    expect(screen.getByRole("status")).toHaveTextContent("(2 wrong guesses)");
  });

  describe("a near miss (the server sends the answer as a suggestion)", () => {
    it("says So close and offers the answer; one press guesses it", () => {
      const onGuess = vi.fn();
      render(<TimedRound {...props({ wrongGuesses: 1, lastWrongGuess: "zirafe", suggestion: "Giraffe", onGuess })} />);
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("Not it: “zirafe” (1 wrong guess). So close!");
      expect(status).not.toHaveTextContent("Keep going");
      const offer = screen.getByRole("button", { name: "Did you mean Giraffe?" });
      // Not inside the live region: a status shouldn't hold a control.
      expect(status).not.toContainElement(offer);
      fireEvent.click(offer);
      expect(onGuess).toHaveBeenCalledExactlyOnceWith("Giraffe");
    });

    it("offers nothing after an ordinary wrong guess", () => {
      render(<TimedRound {...props({ wrongGuesses: 1, lastWrongGuess: "zebra" })} />);
      expect(screen.getByRole("status")).toHaveTextContent("Keep going.");
      expect(screen.queryByRole("button", { name: /Did you mean/ })).not.toBeInTheDocument();
    });

    it("doesn't guess twice while a move is on its way", () => {
      const onGuess = vi.fn();
      render(<TimedRound {...props({ wrongGuesses: 1, lastWrongGuess: "zirafe", suggestion: "Giraffe", pending: true, onGuess })} />);
      const offer = screen.getByRole("button", { name: "Did you mean Giraffe?" });
      expect(offer).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(offer);
      expect(onGuess).not.toHaveBeenCalled();
    });

    it("takes the offer away once the round is over", () => {
      render(<TimedRound {...props({ phase: "timedOut", wrongGuesses: 1, lastWrongGuess: "zirafe", suggestion: "Giraffe" })} />);
      expect(screen.queryByRole("button", { name: /Did you mean/ })).not.toBeInTheDocument();
    });
  });

  it("shakes the photo and flashes red on each new wrong guess", () => {
    fakeMotionSetting(false);
    const animate = fakeAnimate();
    const { rerender } = render(<TimedRound {...props()} />);
    const flash = () => document.querySelector("[data-wrong-flash]")!.getAttribute("data-wrong-flash");
    expect(animate).not.toHaveBeenCalled();
    expect(flash()).toBe("off");

    rerender(<TimedRound {...props({ wrongGuesses: 1, lastWrongGuess: "zebra" })} />);
    expect(animate).toHaveBeenCalledOnce();
    expect(animate.mock.contexts[0]).toBe(document.querySelector("[data-photo-stage]"));
    expect(flash()).toBe("on");
    advance(500);
    expect(flash()).toBe("off");

    rerender(<TimedRound {...props({ wrongGuesses: 2, lastWrongGuess: "zebra" })} />);
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it("stops the red flash as soon as the round ends, so the clear photo isn't tinted", () => {
    const { rerender } = render(<TimedRound {...props()} />);
    rerender(<TimedRound {...props({ wrongGuesses: 1, lastWrongGuess: "zebra" })} />);
    expect(document.querySelector("[data-wrong-flash]")).toHaveAttribute("data-wrong-flash", "on");
    rerender(
      <TimedRound
        {...props({ phase: "correct", wrongGuesses: 1, result: { answer: "giraffe", points: 9_000, seconds: 1 } })}
      />,
    );
    expect(document.querySelector("[data-wrong-flash]")).toHaveAttribute("data-wrong-flash", "off");
  });

  it("doesn't shake with reduced motion (the red flash and the message still show)", () => {
    fakeMotionSetting(true);
    const animate = fakeAnimate();
    const { rerender } = render(<TimedRound {...props()} />);
    rerender(<TimedRound {...props({ wrongGuesses: 1, lastWrongGuess: "zebra" })} />);
    expect(animate).not.toHaveBeenCalled();
    expect(document.querySelector("[data-wrong-flash]")).toHaveAttribute("data-wrong-flash", "on");
    expect(screen.getByRole("status")).toHaveTextContent("Not it");
  });

  it("doesn't shake for wrong guesses made before a refresh", () => {
    fakeMotionSetting(false);
    const animate = fakeAnimate();
    render(<TimedRound {...props({ wrongGuesses: 3, lastWrongGuess: "zebra" })} />);
    expect(animate).not.toHaveBeenCalled();
  });
});

describe("time's up", () => {
  it("stops guessing and asks the server once when the local clock hits the limit", () => {
    const onTimeUp = vi.fn();
    const onGuess = vi.fn();
    render(<TimedRound {...props({ onTimeUp, onGuess })} />);
    advance(SCORING.limitSeconds * 1000 - 100);
    expect(onTimeUp).not.toHaveBeenCalled();
    advance(200);
    expect(onTimeUp).toHaveBeenCalledOnce();
    expect(livePoints()).toBe("0");
    expect(screen.getByRole("textbox", { name: "What is it?" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Time's up.");

    advance(5_000);
    expect(onTimeUp).toHaveBeenCalledOnce();
  });

  it("asks again if the server, a little behind, says the round is still on (review of #262)", () => {
    const onTimeUp = vi.fn();
    const { rerender } = render(<TimedRound {...props({ onTimeUp })} />);
    advance(SCORING.limitSeconds * 1000 + 100);
    expect(onTimeUp).toHaveBeenCalledOnce();

    const behind = SCORING.limitSeconds - 0.3;
    rerender(<TimedRound {...props({ onTimeUp, elapsedSeconds: behind })} />);
    advance(100);
    expect(screen.getByRole("textbox", { name: "What is it?" })).toBeEnabled();
    expect(onTimeUp).toHaveBeenCalledOnce();

    advance(400);
    expect(onTimeUp).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("textbox", { name: "What is it?" })).toBeDisabled();
  });

  it("shows the answer and 0 points once the server says the round timed out", () => {
    render(
      <TimedRound
        {...props({ phase: "timedOut", elapsedSeconds: 30, result: { answer: "giraffe", points: 0, seconds: 30 } })}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Time's up. It was giraffe.");
    // The result card says it; the monitor shows the same figure decoratively (#183).
    expect(within(screen.getByRole("region", { name: "Round result" })).getByText("+0")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "The photo, fully clear" })).toHaveAttribute("src", "/img/test.webp");
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  });
});

describe("after a correct guess", () => {
  const solved = props({
    phase: "correct",
    elapsedSeconds: 6.24,
    result: {
      answer: "giraffe",
      points: 6_212,
      seconds: 6.24,
      credit: { source: "A photographer", license: "CC BY-SA 4.0", url: "https://example.org/photo" },
    },
  });

  it("shows the clear photo itself (full resolution, not the effect's frame), the answer, the points and the time", () => {
    render(<TimedRound {...solved} />);
    const photo = screen.getByRole("img", { name: "The photo, fully clear" });
    expect(photo.tagName).toBe("IMG");
    expect(photo).toHaveAttribute("src", "/img/test.webp");
    expect(screen.getByRole("status")).toHaveTextContent("Correct! It's giraffe.");
    expect(screen.getByRole("region", { name: "Round result" })).toHaveTextContent("+6,212 points in 6.2 s");
  });

  it("credits the photo, linked to its source", () => {
    render(<TimedRound {...solved} />);
    expect(screen.getByRole("link", { name: "A photographer" })).toHaveAttribute("href", "https://example.org/photo");
    expect(screen.getByText(/CC BY-SA 4.0/)).toBeInTheDocument();
  });

  it("moves focus to Next image, which goes on", () => {
    const onNext = vi.fn();
    render(<TimedRound {...solved} onNext={onNext} />);
    const next = screen.getByRole("button", { name: "Next image" });
    expect(next).toHaveFocus();
    fireEvent.click(next);
    expect(onNext).toHaveBeenCalledOnce();
  });

  it("says See results on the last image", () => {
    render(<TimedRound {...solved} isLastRound />);
    expect(screen.getByRole("button", { name: "See results" })).toBeInTheDocument();
  });
});

describe("the monitor keeps its shape (#183)", () => {
  it("shows a decorative readout and track before the round, so Start doesn't move the photo", () => {
    render(<TimedRound {...props({ phase: "ready", imageSrc: null })} />);
    const readout = document.querySelector("[data-readout]")!;
    expect(readout).toHaveAttribute("aria-hidden", "true");
    expect(readout).toHaveTextContent(formatPoints(SCORING.maxPoints));
    expect(document.querySelector("[data-timer-fill]")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows the round's points on the monitor once it's over", () => {
    render(<TimedRound {...props({ phase: "correct", result: { answer: "giraffe", points: 6_212, seconds: 6.2 } })} />);
    expect(document.querySelector("[data-readout]")).toHaveTextContent("+6,212pts");
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  });

  it("fills the timer bar with a transform, not a width", () => {
    render(<TimedRound {...props()} />);
    advance(3_000);
    const fill = document.querySelector<HTMLElement>("[data-timer-fill]")!;
    expect(fill.style.transform).toMatch(/^scaleX\(0\.1/u);
    expect(fill.style.width).toBe("");
  });
});

describe("Beat the AI (#278)", () => {
  it("shows the AI's time as a target once the clock runs, not before Start round (#328)", () => {
    const { rerender } = render(<TimedRound {...props({ phase: "ready", imageSrc: null, aiSolvedSeconds: 6.5 })} />);
    expect(screen.queryByText(/the AI/u)).not.toBeInTheDocument();
    rerender(<TimedRound {...props({ aiSolvedSeconds: 6.5 })} />);
    expect(screen.getByText("The AI got this at 6.5 s. Can you beat it?")).toBeInTheDocument();
  });

  it("says how you did in the round's result once it's over", () => {
    const { rerender } = render(
      <TimedRound {...props({ phase: "correct", aiSolvedSeconds: 6.5, result: { answer: "giraffe", points: 6_212, seconds: 4.2 } })} />,
    );
    const result = () => screen.getByRole("region", { name: "Round result" });
    expect(within(result()).getByText("You beat the AI! It needed 6.5 s.")).toBeInTheDocument();
    expect(screen.queryByText(/Can you beat it/)).not.toBeInTheDocument();

    rerender(<TimedRound {...props({ phase: "correct", aiSolvedSeconds: 6.5, result: { answer: "giraffe", points: 100, seconds: 9 } })} />);
    expect(within(result()).getByText("The AI was faster, at 6.5 s.")).toBeInTheDocument();

    rerender(<TimedRound {...props({ phase: "timedOut", aiSolvedSeconds: 6.5, result: { answer: "giraffe", points: 0, seconds: 30 } })} />);
    expect(within(result()).getByText("The AI got it at 6.5 s.")).toBeInTheDocument();
  });

  it("shows nothing about the AI when it has no result for the photo", () => {
    const { rerender } = render(<TimedRound {...props({ aiSolvedSeconds: null })} />);
    expect(screen.queryByText(/the AI/)).not.toBeInTheDocument();
    rerender(<TimedRound {...props({ phase: "correct", result: { answer: "giraffe", points: 6_212, seconds: 4.2 } })} />);
    expect(screen.queryByText(/the AI/)).not.toBeInTheDocument();
  });
});
