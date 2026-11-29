import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScoreHeader } from "./LiveScore";

const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, "");

describe("ScoreHeader", () => {
  it("shows the image number and the running total", () => {
    expect(text(<ScoreHeader index={1} count={3} total={150} />)).toBe("Image 2 of 3Score 150");
  });

  it("adds a decorative tile per image without changing what it says (#183)", () => {
    const header = <ScoreHeader index={1} count={3} total={150} outcomes={["correct"]} />;
    expect(text(header)).toBe("Image 2 of 3Score 150");
    const html = renderToStaticMarkup(header);
    expect(html).toContain('aria-hidden="true"');
    expect([...html.matchAll(/data-image-pip="(\w+)"/g)].map((m) => m[1])).toEqual(["correct", "current", "next"]);
  });
});
