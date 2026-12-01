import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Spec for the CSS motion that holds text: text moves, never fades, so an
// accessibility scan at any moment sees the final colours (#291, #336).

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

/** The body of `@keyframes name`, or null if there's none. */
function keyframes(name: string): string | null {
  return new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`, "u").exec(css)?.[1] ?? null;
}

describe("badge-pop", () => {
  it("grows the badge without ever changing its opacity", () => {
    const frames = keyframes("badge-pop");
    expect(frames).toMatch(/scale\(0\.9\)/u);
    expect(frames).not.toMatch(/opacity/u);
  });
});
