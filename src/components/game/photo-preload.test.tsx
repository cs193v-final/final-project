// @vitest-environment jsdom
// Spec for loading the round's photo before its clock starts (#279).
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deferredPhoto, fakeCanvas, removeFakeCanvas, testPhoto } from "@/test/fakeCanvas";
import {
  canStart,
  PHOTO_QUIET_MS,
  PHOTO_SLOW_MS,
  photoStatusText,
  preloadPhoto,
  usePhotoPreload,
  useStartAfterPhoto,
} from "./photo-preload";

/** Let pending promise callbacks run (a few deep). */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  removeFakeCanvas();
});

describe("preloadPhoto", () => {
  it("loads and decodes a photo once: later calls share the same decoded image", async () => {
    fakeCanvas({ "/img/a.webp": testPhoto() });
    const decode = vi.spyOn(HTMLImageElement.prototype, "decode");
    const first = await preloadPhoto("/img/a.webp");
    const again = await preloadPhoto("/img/a.webp");
    expect(again).toBe(first);
    expect(first.getAttribute("src")).toBe("/img/a.webp");
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("rejects a photo that doesn't load, and tries it again next time", async () => {
    fakeCanvas({ "/img/a.webp": "fail" });
    await expect(preloadPhoto("/img/a.webp")).rejects.toThrow();
    fakeCanvas({ "/img/a.webp": testPhoto() }, {});
    const decode = vi.spyOn(HTMLImageElement.prototype, "decode");
    await expect(preloadPhoto("/img/a.webp")).resolves.toBeInstanceOf(HTMLImageElement);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("accepts a photo whose decode() was refused but that did load (some browsers refuse very large ones)", async () => {
    fakeCanvas({ "/img/big.webp": "fail" });
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1600);
    await expect(preloadPhoto("/img/big.webp")).resolves.toBeInstanceOf(HTMLImageElement);
  });

  it("keeps only the last few photos decoded", async () => {
    fakeCanvas({}, { otherwise: testPhoto() });
    const decode = vi.spyOn(HTMLImageElement.prototype, "decode");
    for (const name of ["a", "b", "c", "d"]) await preloadPhoto(`/img/${name}.webp`);
    expect(decode).toHaveBeenCalledTimes(4);
    await preloadPhoto("/img/d.webp"); // kept
    await preloadPhoto("/img/b.webp"); // kept
    expect(decode).toHaveBeenCalledTimes(4);
    await preloadPhoto("/img/a.webp"); // the oldest, dropped: loaded again
    expect(decode).toHaveBeenCalledTimes(5);
  });
});

describe("usePhotoPreload", () => {
  it("is waiting (nothing said yet), then ready once the photo is decoded", async () => {
    const slow = deferredPhoto();
    fakeCanvas({ "/img/a.webp": slow.photo });
    const { result } = renderHook(() => usePhotoPreload("/img/a.webp"));
    expect(result.current.status).toBe("waiting");
    slow.load();
    await settle();
    expect(result.current.status).toBe("ready");
  });

  it("says it failed, and loads it again on retry", async () => {
    fakeCanvas({ "/img/a.webp": "fail" });
    const { result } = renderHook(() => usePhotoPreload("/img/a.webp"));
    await settle();
    expect(result.current.status).toBe("failed");
    fakeCanvas({ "/img/a.webp": testPhoto() });
    act(() => result.current.retry());
    expect(result.current.status).toBe("waiting");
    await settle();
    expect(result.current.status).toBe("ready");
  });

  it(`is loading after ${PHOTO_QUIET_MS} ms, slow after ${PHOTO_SLOW_MS / 1000} s, then ready if it does load`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const slow = deferredPhoto();
    fakeCanvas({ "/img/a.webp": slow.photo });
    const { result } = renderHook(() => usePhotoPreload("/img/a.webp"));
    act(() => void vi.advanceTimersByTime(PHOTO_QUIET_MS - 1));
    expect(result.current.status).toBe("waiting");
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.status).toBe("loading");
    act(() => void vi.advanceTimersByTime(PHOTO_SLOW_MS - PHOTO_QUIET_MS - 1));
    expect(result.current.status).toBe("loading");
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.status).toBe("slow");
    slow.load();
    await settle();
    expect(result.current.status).toBe("ready");
  });

  it("starts over for a new photo", async () => {
    fakeCanvas({ "/img/a.webp": testPhoto(), "/img/b.webp": "pending" });
    const { result, rerender } = renderHook(({ src }) => usePhotoPreload(src), { initialProps: { src: "/img/a.webp" } });
    await settle();
    expect(result.current.status).toBe("ready");
    rerender({ src: "/img/b.webp" });
    expect(result.current.status).toBe("waiting");
  });

  it("is null when there's no photo to wait for", () => {
    expect(renderHook(() => usePhotoPreload(undefined)).result.current.status).toBeNull();
    expect(renderHook(() => usePhotoPreload(null)).result.current.status).toBeNull();
  });
});

describe("useStartAfterPhoto: Start round waits for the photo", () => {
  const hook = (src: string | null, onStart = vi.fn()) => {
    const view = renderHook(({ s }) => useStartAfterPhoto(s, onStart), { initialProps: { s: src } });
    return { ...view, onStart };
  };

  it("starts at once when the photo is already in", async () => {
    fakeCanvas({ "/img/a.webp": testPhoto() });
    const { result, onStart } = hook("/img/a.webp");
    await settle();
    act(() => result.current.press());
    expect(onStart).toHaveBeenCalledOnce();
    expect(result.current.queued).toBe(false);
  });

  it("pressed while the photo loads, waits for it, then starts the round once, not before", async () => {
    const slow = deferredPhoto();
    fakeCanvas({ "/img/a.webp": slow.photo });
    const { result, onStart, rerender } = hook("/img/a.webp");
    act(() => result.current.press());
    expect(onStart).not.toHaveBeenCalled();
    expect(result.current.queued).toBe(true);
    slow.load();
    await settle();
    expect(onStart).toHaveBeenCalledOnce();
    expect(result.current.queued).toBe(false);
    rerender({ s: "/img/a.webp" }); // a re-render (a new onStart, say) doesn't start it again
    expect(onStart).toHaveBeenCalledOnce();
  });

  it(`starts a waiting round once the photo has taken ${PHOTO_SLOW_MS / 1000} s (the cap)`, () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fakeCanvas({ "/img/a.webp": "pending" });
    const { result, onStart } = hook("/img/a.webp");
    act(() => result.current.press());
    act(() => void vi.advanceTimersByTime(PHOTO_SLOW_MS - 1));
    expect(onStart).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("drops a waiting start if the photo fails: Try again, then Start round again", async () => {
    fakeCanvas({ "/img/a.webp": "fail" });
    const { result, onStart } = hook("/img/a.webp");
    act(() => result.current.press());
    await settle();
    expect(result.current).toMatchObject({ status: "failed", queued: false });
    fakeCanvas({ "/img/a.webp": testPhoto() });
    act(() => result.current.retry());
    await settle();
    expect(result.current.status).toBe("ready");
    expect(onStart).not.toHaveBeenCalled(); // the player may have walked away
    act(() => result.current.press());
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("forgets a waiting start when the round changes, so the next round never starts by itself", async () => {
    fakeCanvas({ "/img/a.webp": "pending", "/img/b.webp": testPhoto() });
    const { result, onStart, rerender } = hook("/img/a.webp");
    act(() => result.current.press());
    rerender({ s: null }); // between rounds
    rerender({ s: "/img/b.webp" });
    await settle();
    expect(result.current).toMatchObject({ status: "ready", queued: false });
    expect(onStart).not.toHaveBeenCalled();
  });

  it("starts at once with no photo to wait for", () => {
    const { result, onStart } = hook(null);
    act(() => result.current.press());
    expect(onStart).toHaveBeenCalledOnce();
  });
});

describe("Start round and what the ready screen says", () => {
  it("lets the round start once the photo is ready, when it's slow (the cap), or with no photo; not while loading or failed", () => {
    expect([null, "waiting", "loading", "slow", "ready", "failed"].map((s) => canStart(s as Parameters<typeof canStart>[0]))).toEqual([
      true,
      false,
      false,
      true,
      true,
      false,
    ]);
  });

  it("says what's happening in words, and nothing once it's ready", () => {
    expect(photoStatusText("waiting")).toBe(""); // most photos decode before there's anything to say
    expect(photoStatusText("loading")).toBe("Loading the photo…");
    expect(photoStatusText("slow")).toMatch(/still loading.*start anyway.*clock runs/);
    expect(photoStatusText("failed")).toMatch(/didn't load.*try again/);
    expect(photoStatusText("ready")).toBe("");
    expect(photoStatusText(null)).toBe("");
    // Start round pressed early: say why nothing has happened yet, at once.
    expect(photoStatusText("waiting", true)).toBe("Loading the photo… The round starts as soon as it's in.");
    expect(photoStatusText("loading", true)).toBe("Loading the photo… The round starts as soon as it's in.");
  });
});
