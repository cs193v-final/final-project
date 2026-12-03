// The "use cache" functions keyed by a date refuse a future or malformed one
// themselves (audit N11, #350): Next can run each directly as a Server Action
// with any argument, so they can't trust their callers to pass today.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { assertNotFutureDate } from "@/game/daily-date";

const db = vi.hoisted(() => ({
  intro: vi.fn(async (_db: unknown, date: string) => ({ date })),
  credits: vi.fn(async () => []),
  top: vi.fn(async () => ({ top: [], players: 0 })),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => {} }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/db", () => ({ getDb: () => ({}) }));
vi.mock("@/crypto/vault", () => ({ getVault: () => ({}) }));
vi.mock("@/auth/session", () => ({ getCurrentUser: async () => null }));
vi.mock("@/db/daily", () => ({ getDailyIntro: db.intro, getDailyPack: vi.fn() }));
vi.mock("@/db/credits", () => ({ getPastDailyCredits: db.credits }));
vi.mock("@/db/leaderboard", () => ({ getDailyTop: db.top, getDailyRank: vi.fn() }));

const { cachedIntro, dailyDateAt } = await import("./daily");
const { cachedCredits } = await import("./credits");
const { cachedTop } = await import("./leaderboard");

// Noon in Pacific time, where the daily resets: the same day in UTC too.
const NOW = new Date("2026-12-02T20:00:00Z");
const TODAY = "2026-12-02";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe("assertNotFutureDate", () => {
  it("accepts today and earlier days", () => {
    expect(() => assertNotFutureDate(TODAY, TODAY)).not.toThrow();
    expect(() => assertNotFutureDate("2026-11-30", TODAY)).not.toThrow();
    expect(() => assertNotFutureDate("2025-12-31", TODAY)).not.toThrow();
  });

  it("refuses a later day, by a day or a year", () => {
    expect(() => assertNotFutureDate("2026-12-03", TODAY)).toThrow(/after today/);
    expect(() => assertNotFutureDate("2027-01-01", TODAY)).toThrow(/after today/);
  });

  it("refuses anything that isn't a real YYYY-MM-DD date", () => {
    for (const bad of ["2026-02-30", "2026-12-2", "12/02/2026", "", "2026-12-02T00:00:00Z", "9999-99-99"]) {
      expect(() => assertNotFutureDate(bad, TODAY), bad).toThrow(RangeError);
    }
    for (const bad of [undefined, null, 20261202, ["2026-12-02"], { date: TODAY }]) {
      expect(() => assertNotFutureDate(bad, TODAY), String(bad)).toThrow(RangeError);
    }
  });
});

describe.each([
  { name: "the daily intro (cachedIntro)", call: (date: unknown) => cachedIntro(date as string), read: () => db.intro },
  { name: "the photo credits (cachedCredits)", call: (date: unknown) => cachedCredits(date as string), read: () => db.credits },
  { name: "the leaderboard's top list (cachedTop)", call: (date: unknown) => cachedTop(date as string), read: () => db.top },
])("$name", ({ call, read }) => {
  it("works for today and past days", async () => {
    expect(dailyDateAt(new Date())).toBe(TODAY);
    await expect(call(TODAY)).resolves.toBeDefined();
    await expect(call("2026-12-01")).resolves.toBeDefined();
    expect(read()).toHaveBeenCalledTimes(2);
  });

  it("refuses a future day without reading the database", async () => {
    await expect(call("2026-12-03")).rejects.toThrow(/after today/);
    await expect(call("2026-12-14")).rejects.toThrow(/after today/);
    expect(read()).not.toHaveBeenCalled();
  });

  it("refuses a malformed date without reading the database", async () => {
    await expect(call("2026-02-30")).rejects.toThrow(RangeError);
    await expect(call({ date: TODAY })).rejects.toThrow(RangeError);
    expect(read()).not.toHaveBeenCalled();
  });
});
