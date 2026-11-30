// Spec for how the image picker talks to other sites (#327): one User-Agent
// on every request, at most two downloads at once from Wikimedia, a pause
// between API calls, and a polite recovery from HTTP 429/503. All HTTP is
// mocked, with a fake clock; no test touches the network or really waits.
import { describe, expect, it, vi } from "vitest";

import { createHttp, fetchWithBackoff, MAX_WAIT_MS, retryAfterMs, USER_AGENT, type Fetch, type HttpOptions } from "./http.ts";

/** A fake clock that `sleep` moves on, recording each wait. */
function clock(start = Date.UTC(2026, 10, 30, 9, 0, 0)) {
  let t = start;
  const waits: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      waits.push(ms);
      t += ms;
    },
    waits,
  };
}

const reply = (status: number, headers: Record<string, string> = {}, body = status === 200 ? "ok" : "") => new Response(body, { status, headers });

function http(fetchFn: Fetch, extra: Partial<HttpOptions> = {}) {
  const c = clock();
  const lines: string[] = [];
  return { c, lines, http: createHttp({ fetch: fetchFn, sleep: c.sleep, now: c.now, log: (l) => lines.push(l), pauseMs: 1500, ...extra }) };
}

describe("User-Agent", () => {
  it("follows Wikimedia's policy: tool and version, the repo as contact, then the library and its version", () => {
    expect(USER_AGENT).toMatch(/^ZoomOutPicker\/1\.0 \(https:\/\/github\.com\/cs193v-final\/final-project\) Node\.js\/\d+\.\d+\.\d+ undici\/\S+$/u);
    expect(USER_AGENT).not.toMatch(/@/u); // never a personal email
  });

  it("is sent on every request: Openverse, Commons, Wikimedia images, NASA", async () => {
    const fetchFn = vi.fn<Fetch>(async () => reply(200));
    const { http: h } = http(fetchFn);
    const urls = [
      "https://api.openverse.org/v1/images/?q=giraffe",
      "https://commons.wikimedia.org/w/api.php?action=query",
      "https://upload.wikimedia.org/wikipedia/commons/a/ab/Giraffe.jpg",
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Giraffe.jpg/1280px-Giraffe.jpg",
      "https://images-api.nasa.gov/search?q=golden+gate+bridge",
      "https://images-assets.nasa.gov/image/x/x~medium.jpg",
    ];
    for (const url of urls) await h.request(url);
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual(urls);
    for (const [, init] of fetchFn.mock.calls) expect(init).toEqual({ headers: { "User-Agent": USER_AGENT } });
  });

  it("is also what fetchWithBackoff sends (#325's Wikidata lookups)", async () => {
    const fetchFn = vi.fn<Fetch>().mockResolvedValue(reply(200));
    await fetchWithBackoff("https://www.wikidata.org/w/api.php", fetchFn, vi.fn());
    expect(fetchFn).toHaveBeenCalledWith("https://www.wikidata.org/w/api.php", { headers: { "User-Agent": USER_AGENT } });
  });
});

describe("Retry-After", () => {
  it("reads whole seconds or an HTTP date", () => {
    const now = Date.UTC(2026, 10, 30, 9, 0, 0);
    expect(retryAfterMs(new Headers({ "retry-after": "600" }), now)).toBe(600_000);
    expect(retryAfterMs(new Headers({ "retry-after": "Mon, 30 Nov 2026 09:02:00 GMT" }), now)).toBe(120_000);
    expect(retryAfterMs(new Headers({ "retry-after": "Mon, 30 Nov 2026 08:00:00 GMT" }), now)).toBe(0); // already past
    expect(retryAfterMs(new Headers({ "retry-after": "soon" }), now)).toBeNull();
    expect(retryAfterMs(new Headers(), now)).toBeNull();
  });
});

describe("on HTTP 429 or 503", () => {
  it("waits as long as Retry-After asks (no cap under 15 minutes), then retries", async () => {
    const fetchFn = vi.fn<Fetch>().mockResolvedValueOnce(reply(429, { "retry-after": "600" })).mockResolvedValueOnce(reply(200));
    const { c, lines, http: h } = http(fetchFn);
    const result = await h.request("https://upload.wikimedia.org/x.jpg");
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(result.body.toString()).toBe("ok");
    expect(c.waits).toEqual([600_000]);
    expect(lines.join("\n")).toMatch(/Wikimedia: HTTP 429; waiting 600 s/u); // every wait is logged
  });

  it("waits until an HTTP-date Retry-After", async () => {
    const fetchFn = vi.fn<Fetch>().mockResolvedValueOnce(reply(503, { "retry-after": "Mon, 30 Nov 2026 09:01:30 GMT" })).mockResolvedValueOnce(reply(200));
    const { c, http: h } = http(fetchFn);
    await h.request("https://upload.wikimedia.org/x.jpg");
    expect(c.waits).toEqual([90_000]);
  });

  it("backs off 2, 4, 8 s when the server doesn't say, then gives up and says so", async () => {
    const fetchFn = vi.fn<Fetch>(async () => reply(429)); // a fresh response each time: a body reads once
    const { c, lines, http: h } = http(fetchFn);
    const result = await h.request("https://thumb.wikimedia.org/x.jpg");
    expect(fetchFn).toHaveBeenCalledTimes(4); // the first try and 3 retries
    expect(c.waits).toEqual([2000, 4000, 8000]);
    expect(result).toMatchObject({ ok: false, status: 429, gaveUp: "retries" });
    expect(lines.at(-1)).toMatch(/still HTTP 429 after 3 retries; skipping/u);
  });

  it("pauses the whole host, so other requests don't extend the block", async () => {
    // A clock that only moves when the test says, so we can look while the block is on.
    let t = 0;
    const sleeping: { until: number; wake: () => void }[] = [];
    const sleep = (ms: number) => new Promise<void>((wake) => sleeping.push({ until: t + ms, wake }));
    const started: { url: string; at: number }[] = [];
    let blocked = true;
    const fetchFn: Fetch = async (url) => {
      started.push({ url, at: t });
      if (blocked) {
        blocked = false;
        return reply(429, { "retry-after": "60" });
      }
      return reply(200);
    };
    const h = createHttp({ fetch: fetchFn, sleep, now: () => t, log: () => {} });
    const first = h.request("https://upload.wikimedia.org/a.jpg");
    await vi.waitFor(() => expect(sleeping).toHaveLength(1)); // it got its 429 and is waiting
    const second = h.request("https://thumb.wikimedia.org/b.jpg"); // the other Wikimedia host: same lane
    await vi.waitFor(() => expect(sleeping).toHaveLength(2)); // it waits too, without asking
    expect(started.map((s) => s.url)).toEqual(["https://upload.wikimedia.org/a.jpg"]);
    t = 60_000;
    for (const s of sleeping.splice(0)) s.wake();
    await Promise.all([first, second]);
    expect(started.slice(1).map((s) => s.at)).toEqual([60_000, 60_000]);
    expect(started.slice(1).map((s) => s.url).sort()).toEqual(["https://thumb.wikimedia.org/b.jpg", "https://upload.wikimedia.org/a.jpg"]);
  });

  it("doesn't wait out more than 15 minutes: stops using that host for the run, and reports when it may be used again", async () => {
    const fetchFn = vi.fn<Fetch>(async () => reply(429, { "retry-after": String(MAX_WAIT_MS / 1000 + 60) }));
    const { c, lines, http: h } = http(fetchFn);
    expect(await h.request("https://upload.wikimedia.org/a.jpg")).toMatchObject({ ok: false, gaveUp: "long-wait" });
    expect(await h.request("https://thumb.wikimedia.org/b.jpg")).toMatchObject({ ok: false, status: 0, gaveUp: "stopped" });
    expect(fetchFn).toHaveBeenCalledTimes(1); // the second never went out
    expect(c.waits).toEqual([]);
    expect(h.stopped()).toEqual([{ lane: "Wikimedia", until: c.now() + MAX_WAIT_MS + 60_000 }]);
    expect(lines.join("\n")).toMatch(/Wikimedia asked us to wait 16 minutes/u);
    // Other hosts carry on.
    fetchFn.mockImplementation(async () => reply(200));
    expect((await h.request("https://api.openverse.org/v1/images/?q=giraffe")).ok).toBe(true);
  });

  it("retries a request that got no answer at all (a network error), then reports it", async () => {
    const fetchFn = vi.fn<Fetch>().mockRejectedValueOnce(new Error("ECONNRESET")).mockResolvedValueOnce(reply(200));
    const { c, http: h } = http(fetchFn);
    expect((await h.request("https://images-api.nasa.gov/search?q=x")).ok).toBe(true);
    expect(c.waits).toContain(2000);
  });

  it("doesn't retry other errors", async () => {
    const fetchFn = vi.fn<Fetch>().mockResolvedValue(reply(404));
    const { c, http: h } = http(fetchFn);
    expect(await h.request("https://upload.wikimedia.org/x.jpg")).toMatchObject({ ok: false, status: 404 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(c.waits).toEqual([]);
  });
});

describe("lanes", () => {
  it("never has more than two downloads from Wikimedia at once, across both of its image hosts", async () => {
    let active = 0;
    let most = 0;
    const fetchFn: Fetch = async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return reply(200);
    };
    const h = createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} });
    const urls = Array.from({ length: 6 }, (_, i) => (i % 2 ? `https://thumb.wikimedia.org/${i}.jpg` : `https://upload.wikimedia.org/${i}.jpg`));
    const results = await Promise.all(urls.map((u) => h.request(u)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(most).toBe(2);
  });

  it("counts the whole download, body included, as one of the two", async () => {
    let reading = 0;
    let most = 0;
    const fetchFn: Fetch = async () => {
      const body = new ReadableStream({
        async start(controller) {
          reading++;
          most = Math.max(most, reading);
          await new Promise((resolve) => setTimeout(resolve, 5));
          controller.enqueue(new TextEncoder().encode("x"));
          reading--;
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    };
    const h = createHttp({ fetch: fetchFn, sleep: async () => {}, log: () => {} });
    await Promise.all(Array.from({ length: 5 }, (_, i) => h.request(`https://upload.wikimedia.org/${i}.jpg`)));
    expect(most).toBeLessThanOrEqual(2);
  });

  it("sends API requests one at a time, with the pause between them", async () => {
    const c = clock();
    const at: number[] = [];
    const fetchFn: Fetch = async () => {
      at.push(c.now());
      return reply(200);
    };
    const h = createHttp({ fetch: fetchFn, sleep: c.sleep, now: c.now, log: () => {}, pauseMs: 1500 });
    await Promise.all([1, 2, 3].map((p) => h.request(`https://api.openverse.org/v1/images/?q=giraffe&page=${p}`)));
    expect(at.map((t) => t - at[0]!)).toEqual([0, 1500, 3000]);
  });

  it("refuses a download over the size limit without reading it", async () => {
    const fetchFn = vi.fn<Fetch>(async () => reply(200, { "content-length": String(50 * 1024 * 1024) }, "x"));
    const { http: h } = http(fetchFn);
    expect(await h.request("https://upload.wikimedia.org/huge.jpg", { maxBytes: 1024 })).toMatchObject({ ok: false, gaveUp: "too-large" });
  });
});
