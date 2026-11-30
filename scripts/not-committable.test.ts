// Spec for the shared "would git commit this?" check (#179, #231): private
// content (answers and photos) may only be read from or written to outside the
// repo or a git-ignored folder like content/. Every script that touches private
// content uses it: db:seed, db:solve-ai, images:find, images:review and
// images:preview.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { assertNotCommittable, REPO_ROOT } from "./not-committable.ts";

const cleanup: string[] = [];
afterEach(() => {
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("assertNotCommittable", () => {
  it("allows a folder outside the repo", () => {
    const dir = mkdtempSync(join(tmpdir(), "committable-test-"));
    cleanup.push(dir);
    expect(() => assertNotCommittable(dir)).not.toThrow();
  });

  it("allows content/, which is git-ignored, even before it exists", () => {
    expect(() => assertNotCommittable(join(REPO_ROOT, "content", "candidates", "some-theme"))).not.toThrow();
  });

  it("allows a file that's already in content/", () => {
    mkdirSync(join(REPO_ROOT, "content"), { recursive: true });
    const file = join(REPO_ROOT, "content", `.not-committable-test-${process.pid}.json`);
    writeFileSync(file, "{}");
    cleanup.push(file);
    expect(() => assertNotCommittable(file)).not.toThrow();
  });

  it("refuses a folder in the repo that git would commit", () => {
    expect(() => assertNotCommittable(join(REPO_ROOT, "public", "candidates"))).toThrow(/not git-ignored/);
    expect(() => assertNotCommittable(REPO_ROOT)).toThrow(/not git-ignored/);
  });

  it("refuses a file git already tracks, like a practice photo", () => {
    expect(() => assertNotCommittable(join(REPO_ROOT, "public", "puzzles", "pz-dbdb4dee.jpg"))).toThrow(/not git-ignored/);
  });

  it("treats a folder named ..something inside the repo as inside (security audit L8)", () => {
    expect(() => assertNotCommittable(join(REPO_ROOT, "..photos"))).toThrow(/not git-ignored/);
  });

  it("follows symlinks: a link in the repo to a folder outside it is outside", () => {
    const outside = mkdtempSync(join(tmpdir(), "committable-target-"));
    const link = join(REPO_ROOT, "content", `link-test-${process.pid}`);
    mkdirSync(join(REPO_ROOT, "content"), { recursive: true });
    symlinkSync(outside, link);
    cleanup.push(link, outside);
    expect(() => assertNotCommittable(join(link, "theme"))).not.toThrow();
  });

  it("follows symlinks the other way too: a link in content/ to a folder git would commit is refused", () => {
    const link = join(REPO_ROOT, "content", `link-back-test-${process.pid}`);
    mkdirSync(join(REPO_ROOT, "content"), { recursive: true });
    symlinkSync(join(REPO_ROOT, "public"), link);
    cleanup.push(link);
    expect(() => assertNotCommittable(join(link, "candidates"))).toThrow(/public[/\\]candidates: inside the repo and not git-ignored/);
  });

  it("refuses, naming the reason, when git can't say whether a path is ignored", () => {
    // Not a git repository, so `git check-ignore` fails instead of answering.
    const notARepo = mkdtempSync(join(tmpdir(), "committable-no-git-"));
    cleanup.push(notARepo);
    expect(() => assertNotCommittable(join(notARepo, "theme"), notARepo)).toThrow(/theme: couldn't ask git whether it's ignored/);
  });
});
