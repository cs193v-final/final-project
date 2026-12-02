// @vitest-environment jsdom
// Spec for the Beat the AI badge on the round screen (#66, by solve time #278).
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AiBadge } from "./AiBadge";

describe("AiBadge", () => {
  it("names the time the AI got the photo at, as a target, before the round is over", () => {
    render(<AiBadge aiSolvedSeconds={6.5} />);
    expect(screen.getByText("The AI got this at 6.5 s. Can you beat it?")).toBeInTheDocument();
  });

  it("says how you did once the round is over, in words", () => {
    const cases: [{ outcome: "correct" | "timedOut"; seconds: number }, string][] = [
      [{ outcome: "correct", seconds: 4.2 }, "You beat the AI! It needed 6.5 s."],
      [{ outcome: "correct", seconds: 6.53 }, "A tie: the AI got it at 6.5 s too."],
      [{ outcome: "correct", seconds: 9 }, "The AI was faster, at 6.5 s."],
      [{ outcome: "timedOut", seconds: 15 }, "The AI got it at 6.5 s."],
    ];
    for (const [result, text] of cases) {
      const { unmount } = render(<AiBadge aiSolvedSeconds={6.5} result={result} />);
      expect(screen.getByText(text)).toBeInTheDocument();
      unmount();
    }
  });

  it("shows whole seconds with their tenth, like the round's own time", () => {
    render(<AiBadge aiSolvedSeconds={4} />);
    expect(screen.getByText("The AI got this at 4.0 s. Can you beat it?")).toBeInTheDocument();
  });

  it("shows nothing when the AI has no result for the photo", () => {
    const { container } = render(<AiBadge aiSolvedSeconds={null} />);
    expect(container).toBeEmptyDOMElement();
    render(<AiBadge aiSolvedSeconds={null} result={{ outcome: "correct", seconds: 1 }} />);
    expect(screen.queryByText(/AI/)).not.toBeInTheDocument();
  });
});
