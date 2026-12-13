import { beforeEach, describe, expect, it, vi } from "vitest";
import { RoomChangedError } from "../../../lib/store";
import { processShot } from "../processShot";

const deviceBlob = new Blob(["dummy full-size photo"], { type: "image/jpeg" });
const albumImage = { bytes: new Uint8Array([1, 2, 3]), width: 4, height: 3 };
const geo = { lat: 1, lng: 2, countryCode: "xx" };

function makeSteps() {
  return {
    encodeForDevice: vi.fn(async (): Promise<Blob | null> => deviceBlob),
    onDeviceReady: vi.fn(),
    encodeForAlbum: vi.fn(async () => albumImage),
    locate: vi.fn(async () => geo),
    saveToAlbum: vi.fn(async (): Promise<unknown> => undefined),
  };
}

const never = () => new Promise<never>(() => {});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("processShot", () => {
  it("offers the device copy and records the photo with its location", async () => {
    const steps = makeSteps();
    await expect(processShot(steps)).resolves.toBe("saved");
    expect(steps.onDeviceReady).toHaveBeenCalledExactlyOnceWith(deviceBlob);
    expect(steps.saveToAlbum).toHaveBeenCalledExactlyOnceWith(albumImage, geo);
  });

  it.each(["encodeForAlbum", "locate", "saveToAlbum"] as const)(
    "offers the device copy even if %s never finishes",
    async (step) => {
      const steps = makeSteps();
      steps[step].mockImplementation(never);
      void processShot(steps);
      await flush();
      expect(steps.onDeviceReady).toHaveBeenCalledExactlyOnceWith(deviceBlob);
    },
  );

  it.each(["encodeForAlbum", "saveToAlbum"] as const)(
    "reports only the album as failed when %s fails",
    async (step) => {
      const steps = makeSteps();
      steps[step].mockRejectedValue(new Error("dummy failure"));
      await expect(processShot(steps)).resolves.toBe("failed");
      expect(steps.onDeviceReady).toHaveBeenCalledExactlyOnceWith(deviceBlob);
    },
  );

  it("records without a location when the lookup fails", async () => {
    const steps = makeSteps();
    steps.locate.mockRejectedValue(new Error("dummy failure"));
    await expect(processShot(steps)).resolves.toBe("saved");
    expect(steps.saveToAlbum).toHaveBeenCalledWith(albumImage, null);
  });

  it("reports a changed room separately from a failure", async () => {
    const steps = makeSteps();
    steps.saveToAlbum.mockRejectedValue(new RoomChangedError());
    await expect(processShot(steps)).resolves.toBe("moved");
    expect(steps.onDeviceReady).toHaveBeenCalledOnce();
  });

  it("offers the album-size copy when the full-size encode fails", async () => {
    const steps = makeSteps();
    steps.encodeForDevice.mockResolvedValue(null);
    await expect(processShot(steps)).resolves.toBe("saved");
    const blob = steps.onDeviceReady.mock.calls[0][0] as Blob;
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(albumImage.bytes);
  });

  it("rejects without offering anything when no image could be encoded", async () => {
    const steps = makeSteps();
    steps.encodeForDevice.mockResolvedValue(null);
    steps.encodeForAlbum.mockRejectedValue(new Error("dummy failure"));
    await expect(processShot(steps)).rejects.toThrow("dummy failure");
    expect(steps.onDeviceReady).not.toHaveBeenCalled();
    expect(steps.saveToAlbum).not.toHaveBeenCalled();
  });
});
