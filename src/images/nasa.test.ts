// Spec for NASA as a photo source (#327): which search results are kept, how
// they're credited, and the copyright check. Fixtures are shaped like the
// NASA Image and Video Library's answers, with practice-pack answers only.
import { describe, expect, it } from "vitest";

import { copyrightProblem, NASA_LICENSE, nasaCredit, nasaSearchUrl, onlyNasa, parseNasaItem, type NasaItem } from "./nasa.ts";

const BASE = "https://images-assets.nasa.gov/image/iss064e000001";

/** One search result, like images-api.nasa.gov's: an original 5,504 px wide and a 1,280 px preview. */
const item = (data: Record<string, unknown> = {}, links?: NasaItem["links"]): NasaItem => ({
  href: `${BASE}/collection.json`,
  data: [{ nasa_id: "iss064e000001", title: "Golden Gate Bridge from the International Space Station", media_type: "image", center: "JSC", keywords: ["Golden Gate Bridge", "Earth observation"], ...data }],
  links: links ?? [
    { href: `${BASE}/iss064e000001~medium.jpg`, rel: "alternate", width: 1280, height: 853 },
    { href: `${BASE}/iss064e000001~small.jpg`, rel: "alternate", width: 640, height: 426 },
    { href: `${BASE}/iss064e000001~thumb.jpg`, rel: "preview", width: 640, height: 426 },
    { href: `${BASE}/iss064e000001~large.jpg`, rel: "alternate", width: 1920, height: 1280 },
    { href: `${BASE}/iss064e000001~orig.jpg`, rel: "canonical", width: 5504, height: 3670 },
  ],
});

describe("nasaSearchUrl", () => {
  it("searches images only", () => {
    const url = new URL(nasaSearchUrl("Golden Gate Bridge", 2));
    expect(url.origin + url.pathname).toBe("https://images-api.nasa.gov/search");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: "Golden Gate Bridge", media_type: "image", page: "2" });
  });
});

describe("parseNasaItem", () => {
  it("keeps a wide JPEG photo, with its original's size, the 1,280 px preview and its metadata file", () => {
    const parsed = parseNasaItem(item(), 3000);
    expect(parsed).toEqual({
      photo: {
        nasaId: "iss064e000001",
        title: "Golden Gate Bridge from the International Space Station",
        originalUrl: `${BASE}/iss064e000001~orig.jpg`,
        width: 5504,
        height: 3670,
        previewUrl: `${BASE}/iss064e000001~medium.jpg`,
        metadataUrl: `${BASE}/metadata.json`,
        credit: { source: "NASA Johnson Space Center", license: NASA_LICENSE, url: "https://images.nasa.gov/details/iss064e000001" },
      },
    });
    expect(NASA_LICENSE).toMatch(/NASA.*cropped/u);
  });

  it("checks the original's width, not the preview's", () => {
    const narrow = item({}, [
      { href: `${BASE}/x~medium.jpg`, rel: "alternate", width: 1280, height: 853 },
      { href: `${BASE}/x~orig.jpg`, rel: "canonical", width: 2999, height: 2000 },
    ]);
    expect(parseNasaItem(narrow, 3000)).toEqual({ skip: "under 3000 px wide" });
  });

  it("skips anything but images, originals that aren't JPEG, and results without sizes", () => {
    expect(parseNasaItem(item({ media_type: "video" }), 3000)).toEqual({ skip: "not an image" });
    expect(parseNasaItem(item({}, [{ href: `${BASE}/x~orig.tif`, rel: "canonical", width: 6000, height: 4000 }]), 3000)).toEqual({ skip: "the original isn't a JPEG" });
    expect(parseNasaItem(item({}, [{ href: `${BASE}/x~orig.jpg`, rel: "canonical" }]), 3000)).toEqual({ skip: "no original size" });
    expect(parseNasaItem(item({}, [{ href: `${BASE}/x~orig.jpg`, rel: "canonical", width: 6000, height: 4000 }]), 3000)).toEqual({ skip: "no preview" });
    expect(parseNasaItem({ data: [] }, 3000)).toEqual({ skip: "no NASA id" });
  });

  it("skips logos and insignia, by title or keyword", () => {
    expect(parseNasaItem(item({ title: "NASA Insignia" }), 3000)).toEqual({ skip: "a logo or insignia" });
    expect(parseNasaItem(item({ title: "Expedition 64 crew patch" }), 3000)).toEqual({ skip: "a logo or insignia" });
    expect(parseNasaItem(item({ keywords: ["logo", "Golden Gate Bridge"] }), 3000)).toEqual({ skip: "a logo or insignia" });
  });
});

describe("nasaCredit", () => {
  it("credits NASA and the photographer, else the center, else NASA alone", () => {
    expect(nasaCredit({ photographer: "NASA/Jane Doe", center: "AFRC" }, "a").source).toBe("NASA/Jane Doe");
    expect(nasaCredit({ photographer: "Jane Doe" }, "a").source).toBe("NASA/Jane Doe");
    expect(nasaCredit({ secondary_creator: "NASA/JPL" }, "a").source).toBe("NASA/JPL");
    expect(nasaCredit({ center: "AFRC" }, "a").source).toBe("NASA Armstrong Flight Research Center");
    expect(nasaCredit({ center: "XYZ" }, "a").source).toBe("NASA");
    expect(nasaCredit({}, "a b").url).toBe("https://images.nasa.gov/details/a%20b");
  });
});

describe("copyright", () => {
  it.each(["NASA", "NASA/Jane Doe", "© NASA", "Copyright 2012 NASA", "NASA Goddard", "Public Domain", ""])("accepts %j (NASA only)", (value) => {
    expect(onlyNasa(value)).toBe(true);
  });

  it.each(["© Jane Doe", "Getty Images", "NASA/ESA", "NASA, ESA and Jane Doe", "NASA/JPL-Caltech", "ESA/NASA", "NASA & JAXA"])("rejects %j (another holder)", (value) => {
    expect(onlyNasa(value)).toBe(false);
  });

  it("reads the copyright fields of metadata.json, not the colour profile's", () => {
    const fine = { "EXIF:Copyright": "NASA", "IPTC:CopyrightNotice": "NASA", "XMP:Rights": "NASA", "ICC_Profile:ProfileCopyright": "Copyright 1999 Adobe Systems Incorporated" };
    expect(copyrightProblem(fine)).toBeNull();
    expect(copyrightProblem({})).toBeNull();
    expect(copyrightProblem({ "XMP:Rights": ["NASA", "© ESA"] })).toBe('copyright: "© ESA"');
    expect(copyrightProblem({ "EXIF:Copyright": "Jane Doe Photography" })).toMatch(/Jane Doe Photography/u);
  });
});
