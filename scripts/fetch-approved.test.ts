// Spec for `npm run images:fetch-approved` (#327): downloads the full-size
// photos of a theme's approved candidates. The network is mocked.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Fetch } from "../src/images/http.ts";
import { saveReview } from "../src/images/review.ts";
import { main } from "./fetch-approved.ts";

const root = resolve(import.meta.dirname, "..");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("npm run images:fetch-approved", () => {
  it("prints how to use it without --theme", () => {
    const result = spawnSync(process.execPath, ["scripts/fetch-approved.ts"], { cwd: root, encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Usage: npm run images:fetch-approved -- --theme <theme>/u);
  });

  it("downloads the approved photos' originals and says what it did", async () => {
    const content = join(root, "content", `fetch-approved-test-${process.pid}`); // inside the git-ignored content/
    dirs.push(content);
    const themeDir = join(content, "candidates", "giraffes");
    mkdirSync(themeDir, { recursive: true });
    const original = await sharp({ create: { width: 3200, height: 2000, channels: 3, background: "#c93" } }).jpeg().toBuffer();
    const url = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Giraffe.jpg";
    const c = { id: "pz-0000aaaa", file: "pz-0000aaaa.jpg", preview: "pz-0000aaaa.preview.jpg", answer: "giraffe", width: 3200, height: 2000, credit: { source: "x", license: "CC0 1.0" }, title: "", source: "openverse", sourceId: "ov-1", originalUrl: url };
    writeFileSync(join(themeDir, "candidates.json"), JSON.stringify([c]));
    saveReview(themeDir, c.id, { status: "approved", effect: "zoom" });
    const fetchFn = vi.fn<Fetch>(async () => new Response(new Uint8Array(original), { status: 200 }));
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    expect(await main(["--theme", "giraffes"], fetchFn, content)).toBe(0);
    expect(existsSync(join(themeDir, c.file))).toBe(true);
    expect(lines.at(-1)).toBe("Full-size photos: 1 downloaded, 0 copied from another theme, 0 already here.");
  });

  it("says when a theme has no candidates", async () => {
    const content = mkdtempSync(join(tmpdir(), "fetch-approved-"));
    dirs.push(content);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["--theme", "nothing-here"], vi.fn<Fetch>(), content)).toBe(1);
  });
});
