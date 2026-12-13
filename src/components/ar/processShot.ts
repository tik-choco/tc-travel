// What happens to a photo after the shutter. Saving to the device and recording
// in the album succeed or fail independently: the device copy is offered first,
// and nothing in the album path (compression, location, storage, room) can
// take it away.
import type { GeoPoint } from "../../lib/types";
import { RoomChangedError } from "../../lib/store";

/** "moved": the room selected at the shutter is no longer the active one. */
export type AlbumResult = "saved" | "failed" | "moved";

interface AlbumImage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

interface ShotSteps {
  encodeForDevice: () => Promise<Blob | null>;
  onDeviceReady: (blob: Blob) => void;
  encodeForAlbum: () => Promise<AlbumImage>;
  locate: () => Promise<GeoPoint | null>;
  saveToAlbum: (image: AlbumImage, geo: GeoPoint | null) => Promise<unknown>;
}

/** Resolves with the album result. Rejects only when no image could be encoded
 *  at all, in which case onDeviceReady was never called. */
export async function processShot(steps: ShotSteps): Promise<AlbumResult> {
  const deviceBlob = await steps.encodeForDevice().catch(() => null);
  if (deviceBlob) steps.onDeviceReady(deviceBlob);

  let image: AlbumImage;
  try {
    image = await steps.encodeForAlbum();
  } catch (err) {
    if (!deviceBlob) throw err;
    console.warn("tc-travel: failed to encode the photo for the album", err);
    return "failed";
  }
  // The full-size encode failed, but the smaller album copy is still worth keeping.
  if (!deviceBlob) steps.onDeviceReady(new Blob([new Uint8Array(image.bytes)], { type: "image/jpeg" }));

  const geo = await steps.locate().catch(() => null);
  try {
    await steps.saveToAlbum(image, geo);
    return "saved";
  } catch (err) {
    if (err instanceof RoomChangedError) return "moved";
    console.warn("tc-travel: failed to record the photo in the album", err);
    return "failed";
  }
}
