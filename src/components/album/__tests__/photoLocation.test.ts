import { describe, expect, it, vi } from "vitest";
import { LANGUAGES } from "../../../lib/types";
import {
  DEFAULT_ATTACH_LOCATION,
  createPhotoLocator,
  defaultIncludeLocation,
  resolvePhotoGeo,
  roundCoord,
} from "../photoLocation";

// Capture the album dictionary as registered, without the DOM-bound runtime.
const registered = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock("../../../lib/i18n", () => ({
  registerTranslations: (entries: Record<string, Record<string, unknown>>) => {
    for (const [key, entry] of Object.entries(entries)) registered.set(key, entry);
  },
}));
await import("../album.i18n");

function mockLocator(pos: { lat: number; lng: number } | null = { lat: 35.681236, lng: 139.767125 }) {
  const getPosition = vi.fn(async () => pos);
  const lookupCountry = vi.fn(async () => "jp");
  return { getPosition, lookupCountry, locator: createPhotoLocator({ getPosition, lookupCountry }) };
}

describe("add-photo location", () => {
  it("starts with location off", () => {
    expect(DEFAULT_ATTACH_LOCATION).toBe(false);
  });

  it("does not request the position and saves no location while the switch is off", async () => {
    const { getPosition, locator } = mockLocator();
    for (const source of ["camera", "files"] as const) {
      const geo = await resolvePhotoGeo(DEFAULT_ATTACH_LOCATION, defaultIncludeLocation(source), locator);
      expect(geo).toBeNull();
    }
    expect(getPosition).not.toHaveBeenCalled();
  });

  it("rounds the saved coordinates when the switch is on", async () => {
    const { locator, lookupCountry } = mockLocator({ lat: 35.681236, lng: -139.767125 });
    const geo = await resolvePhotoGeo(true, defaultIncludeLocation("camera"), locator);
    expect(geo).toEqual({ lat: 35.68, lng: -139.77, countryCode: "jp" });
    expect(lookupCountry).toHaveBeenCalledTimes(1);
  });

  it("does not add the current location to photos picked from the device by default", async () => {
    const { getPosition, locator } = mockLocator();
    expect(defaultIncludeLocation("files")).toBe(false);
    expect(await resolvePhotoGeo(true, defaultIncludeLocation("files"), locator)).toBeNull();
    expect(getPosition).not.toHaveBeenCalled();
  });

  it("drops the location for a photo the user removed it from", async () => {
    const { locator } = mockLocator();
    expect(await resolvePhotoGeo(true, false, locator)).toBeNull();
    expect(await resolvePhotoGeo(true, true, locator)).not.toBeNull();
  });

  it("reuses one reading per batch and retries after a failure", async () => {
    const getPosition = vi.fn<() => Promise<{ lat: number; lng: number } | null>>();
    getPosition.mockResolvedValueOnce(null).mockResolvedValue({ lat: 1.234, lng: 5.678 });
    const locator = createPhotoLocator({ getPosition, lookupCountry: async () => "" });
    expect(await locator.locate()).toBeNull();
    expect(await locator.locate()).toEqual({ lat: 1.23, lng: 5.68, countryCode: "" });
    await locator.locate();
    expect(getPosition).toHaveBeenCalledTimes(2);
  });

  it("never stores negative zero", () => {
    expect(Object.is(roundCoord(-0.001), 0)).toBe(true);
  });

  it("translates the new location strings into every language", () => {
    const keys = [
      "album.scopeParty",
      "album.scopePrivate",
      "album.attachLocation",
      "album.attachLocationHint",
      "album.attachLocationHintParty",
      "album.locationFailed",
      "album.locationUnnamed",
      "album.noLocation",
      "album.addLocation",
      "album.removeLocation",
    ];
    for (const lang of LANGUAGES) {
      for (const key of keys) {
        expect(registered.get(key)?.[lang], `${key} in ${lang}`).toBeTruthy();
      }
    }
  });
});
