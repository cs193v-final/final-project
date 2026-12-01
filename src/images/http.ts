// Every request the image picker sends (#327) goes through here, so they all
// follow Wikimedia's User-Agent and API etiquette. Scripts only: app code
// never imports this.
//
// - One User-Agent (`USER_AGENT`) naming the tool, its repo as the contact
//   (never a personal email) and the HTTP library.
// - Lanes: requests to the same host wait for each other. API hosts get one
//   request at a time, with a pause between them. Image hosts allow two at
//   once and no pause; Wikimedia's two image hosts (originals on upload.,
//   thumbnails on thumb.wikimedia.org) share one lane, so it's at most two to
//   Wikimedia in total.
// - On HTTP 429 or 503 the whole lane waits: the server's Retry-After
//   (seconds or a date), else 2, 4, 8 s. Then it retries, up to `retries`
//   times, and returns the last response for the caller to report. A
//   Retry-After longer than `maxWaitMs` (15 minutes) isn't waited out: the
//   lane stops for the rest of the run, so the caller can say when to run it
//   again, instead of sitting there for an hour or retrying early (which can
//   extend the block, #326).
// - Each body is read inside its lane, so "two at once" covers the whole
//   download, not just the headers.
//
// Runs directly in Node 24 (type stripping), so imports keep their `.ts`.

/**
 * Wikimedia's User-Agent policy: `<client>/<version> (<contact>) <library>/<version>`.
 * Node's built-in fetch is undici.
 */
export const USER_AGENT = `ZoomOutPicker/1.0 (https://github.com/cs193v-final/final-project) Node.js/${process.versions.node} undici/${process.versions.undici ?? "unknown"}`;

export type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;
export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The longest Retry-After we wait out. Wikimedia asked for 10 minutes when it blocked us (#326). */
export const MAX_WAIT_MS = 15 * 60 * 1000;

/** Image hosts: two requests at once, no pause. Both Wikimedia hosts share one lane. */
const IMAGE_LANES: Record<string, string> = {
  "upload.wikimedia.org": "Wikimedia",
  "thumb.wikimedia.org": "Wikimedia",
  "images-assets.nasa.gov": "NASA images",
};
const IMAGE_CONCURRENCY = 2;

/**
 * How long a 429 or 503 asks us to wait, from its Retry-After header (whole
 * seconds or an HTTP date), or `null` if it doesn't say.
 */
export function retryAfterMs(headers: Headers, now: number): number | null {
  const value = headers.get("retry-after")?.trim();
  if (value === undefined || value === "") return null;
  if (/^\d+$/u.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** What `request` got. The body is already read (capped at `maxBytes`). */
export type HttpResult = {
  url: string;
  status: number; // 0 when the request never got an answer (network error, or the lane had stopped)
  ok: boolean;
  headers: Headers;
  body: Buffer;
  /** Set when we gave up: what the caller should report. */
  gaveUp?: "retries" | "long-wait" | "stopped" | "network" | "too-large";
};

export type HttpOptions = {
  fetch: Fetch;
  sleep: Sleep;
  log: (line: string) => void;
  now?: () => number; // tests pass a fake clock that their `sleep` moves on
  pauseMs?: number; // between two requests to the same API host (default 1500)
  retries?: number; // after the first try (default 3)
  maxWaitMs?: number; // default MAX_WAIT_MS
};

/** A lane that stopped: Wikimedia (say) asked us to wait longer than we will. */
export type StoppedLane = { lane: string; until: number };

export type Http = {
  request(url: string, options?: { maxBytes?: number }): Promise<HttpResult>;
  /** Lanes that stopped during this run, with when the server said to come back. */
  stopped(): StoppedLane[];
};

type Lane = {
  name: string;
  concurrency: number;
  pauseMs: number;
  active: number;
  waiting: (() => void)[];
  nextStart: number; // no request starts before this (the pause)
  blockedUntil: number; // Retry-After
  stoppedUntil: number | null;
};

const timeOfDay = (ms: number) => new Date(ms).toTimeString().slice(0, 8);

export function createHttp(options: HttpOptions): Http {
  const { fetch: fetchFn, sleep, log } = options;
  const now = options.now ?? Date.now;
  const pauseMs = options.pauseMs ?? 1500;
  const retries = options.retries ?? 3;
  const maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
  const lanes = new Map<string, Lane>();

  function laneFor(url: string): Lane {
    const host = new URL(url).host;
    const image = IMAGE_LANES[host];
    const name = image ?? host;
    let lane = lanes.get(name);
    if (lane === undefined) {
      lane = {
        name,
        concurrency: image === undefined ? 1 : IMAGE_CONCURRENCY,
        pauseMs: image === undefined ? pauseMs : 0,
        active: 0,
        waiting: [],
        nextStart: 0,
        blockedUntil: 0,
        stoppedUntil: null,
      };
      lanes.set(name, lane);
    }
    return lane;
  }

  async function acquire(lane: Lane) {
    for (;;) {
      if (lane.stoppedUntil !== null) return;
      if (lane.active < lane.concurrency) {
        const wait = Math.max(lane.blockedUntil, lane.nextStart) - now();
        if (wait <= 0) {
          lane.active++;
          lane.nextStart = now() + lane.pauseMs;
          return;
        }
        await sleep(wait);
        continue;
      }
      await new Promise<void>((resolve) => lane.waiting.push(resolve));
    }
  }

  function release(lane: Lane) {
    lane.active--;
    lane.waiting.shift()?.();
  }

  const empty = (url: string, gaveUp: HttpResult["gaveUp"]): HttpResult => ({ url, status: 0, ok: false, headers: new Headers(), body: Buffer.alloc(0), gaveUp });

  /** One try, holding a place in the lane until the body is read. */
  async function attempt(lane: Lane, url: string, maxBytes: number): Promise<HttpResult> {
    await acquire(lane);
    if (lane.stoppedUntil !== null) return empty(url, "stopped");
    try {
      const response = await fetchFn(url, { headers: { "User-Agent": USER_AGENT } });
      const declared = Number(response.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel();
        return { url, status: response.status, ok: false, headers: response.headers, body: Buffer.alloc(0), gaveUp: "too-large" };
      }
      const body = Buffer.from(await response.arrayBuffer());
      if (body.length > maxBytes) return { url, status: response.status, ok: false, headers: response.headers, body: Buffer.alloc(0), gaveUp: "too-large" };
      return { url, status: response.status, ok: response.ok, headers: response.headers, body };
    } catch {
      return empty(url, "network");
    } finally {
      release(lane);
    }
  }

  async function request(url: string, { maxBytes = 60 * 1024 * 1024 }: { maxBytes?: number } = {}): Promise<HttpResult> {
    const lane = laneFor(url);
    for (let tries = 0; ; tries++) {
      const result = await attempt(lane, url, maxBytes);
      const busy = result.status === 429 || result.status === 503;
      if (!busy && result.gaveUp !== "network") return result;
      if (tries >= retries) {
        log(`  ${lane.name}: still ${result.status === 0 ? "unreachable" : `HTTP ${result.status}`} after ${retries} retries; skipping this one`);
        return { ...result, gaveUp: "retries" };
      }
      const asked = busy ? retryAfterMs(result.headers, now()) : null;
      const wait = asked ?? 2 ** (tries + 1) * 1000;
      if (wait > maxWaitMs) {
        lane.stoppedUntil = now() + wait;
        log(`  ${lane.name} asked us to wait ${Math.round(wait / 60000)} minutes (HTTP ${result.status}); not using it again this run`);
        return { ...result, gaveUp: "long-wait" };
      }
      // The whole lane waits, so other requests don't extend the block.
      lane.blockedUntil = Math.max(lane.blockedUntil, now() + wait);
      log(`  ${lane.name}: ${result.status === 0 ? "no answer" : `HTTP ${result.status}`}; waiting ${Math.round(wait / 1000)} s (until ${timeOfDay(lane.blockedUntil)}), then retrying`);
    }
  }

  return {
    request,
    stopped: () => [...lanes.values()].flatMap((l) => (l.stoppedUntil === null ? [] : [{ lane: l.name, until: l.stoppedUntil }])),
  };
}

/**
 * One GET with the project's User-Agent and the same 429/503 handling, for
 * callers that don't need lanes (#325's Wikidata lookups). Returns the last
 * response after `retries`, or at once if the server asks for more than
 * `MAX_WAIT_MS`.
 */
export async function fetchWithBackoff(url: string, fetchFn: Fetch, sleep: Sleep, retries = 4): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetchFn(url, { headers: { "User-Agent": USER_AGENT } });
    if ((response.status !== 429 && response.status !== 503) || attempt >= retries) return response;
    const wait = retryAfterMs(response.headers, Date.now()) ?? 2 ** (attempt + 1) * 1000;
    if (wait > MAX_WAIT_MS) return response;
    await sleep(wait);
  }
}
