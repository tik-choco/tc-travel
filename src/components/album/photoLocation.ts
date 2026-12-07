// Location handling for photos added from the album sheet, kept free of DOM and
// component state so the privacy defaults can be unit-tested in node.
//
// Defaults: nothing is located unless the user turns "Add location" on, photos
// picked from the device never get the current position unless the user adds
// it to that photo, and shared coordinates are rounded to about 1 km — enough
// to resolve the town or country, not the exact spot.
import type { GeoPoint } from "../../lib/types";

export type PhotoSource = "camera" | "files";

/** Decimal places kept for shared coordinates (2 ≈ 1.1 km at the equator). */
export const LOCATION_DECIMALS = 2;

export function roundCoord(value: number): number {
  const f = 10 ** LOCATION_DECIMALS;
  const rounded = Math.round(value * f) / f;
  // Avoid "-0" leaking into stored data.
  return rounded === 0 ? 0 : rounded;
}

/** The sheet's "Add location" switch starts off. */
export const DEFAULT_ATTACH_LOCATION = false;

/** Whether a photo uses the current location once the switch is on. A camera
 * shot is taken here and now; a photo picked from the device was usually taken
 * somewhere else, so it starts without one. */
export function defaultIncludeLocation(source: PhotoSource): boolean {
  return source === "camera";
}

export interface RawPosition {
  lat: number;
  lng: number;
}

export interface LocatorDeps {
  getPosition: () => Promise<RawPosition | null>;
  lookupCountry: (lat: number, lng: number) => Promise<string>;
}

export interface PhotoLocator {
  /** Current location, already rounded. Shared across calls so every photo in
   * one batch gets the same reading; a failed attempt can be retried. */
  locate: () => Promise<GeoPoint | null>;
}

export function createPhotoLocator(deps: LocatorDeps): PhotoLocator {
  let inflight: Promise<GeoPoint | null> | null = null;
  const run = async (): Promise<GeoPoint | null> => {
    try {
      const pos = await deps.getPosition();
      if (!pos) return null;
      let countryCode = "";
      try {
        countryCode = await deps.lookupCountry(pos.lat, pos.lng);
      } catch {
        // Keep the rounded point even if the country can't be resolved.
      }
      return { lat: roundCoord(pos.lat), lng: roundCoord(pos.lng), countryCode };
    } catch {
      return null;
    }
  };
  return {
    locate() {
      if (!inflight) {
        inflight = run().then((geo) => {
          if (!geo) inflight = null;
          return geo;
        });
      }
      return inflight;
    },
  };
}

/** The location saved with one photo: null unless the switch is on and the
 * photo itself keeps its location. The locator is only consulted then. */
export async function resolvePhotoGeo(
  attach: boolean,
  include: boolean,
  locator: PhotoLocator,
): Promise<GeoPoint | null> {
  if (!attach || !include) return null;
  return locator.locate();
}

/** One-shot browser geolocation: 5s timeout, resolves null on deny/timeout. */
export function getBrowserPosition(): Promise<RawPosition | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { timeout: 5000, maximumAge: 60_000 },
    );
  });
}
