// A photo may only be recorded in the destination selected at the shutter.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

const { storageAdd, docs } = vi.hoisted(() => ({ storageAdd: vi.fn(), docs: [] as Y.Doc[] }));

vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: storageAdd, storage_get: vi.fn() }));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {} }));
vi.mock("../collab", () => ({
  isValidRoomId: () => true,
  CollabSession: class {
    doc = new Y.Doc();
    constructor() {
      docs.push(this.doc);
    }
    async join() {}
    transact(fn: () => void) {
      this.doc.transact(fn);
    }
    setUser() {}
    destroy() {}
  },
}));

import { addPhotoAuto, currentPhotoDestination } from "../memories";
import { joinRoom, leaveRoom, RoomChangedError } from "../store";

const bytes = new Uint8Array([1, 2, 3]);
const meta = { caption: "", geo: null, width: 4, height: 3, arShot: true };
const photoCount = (doc: Y.Doc) => doc.getArray("photos").length;

let items: Map<string, string>;

beforeEach(() => {
  items = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  });
  docs.length = 0;
  storageAdd.mockReset().mockResolvedValue("dummy-cid");
});

afterEach(async () => {
  await leaveRoom();
  vi.unstubAllGlobals();
});

describe("addPhotoAuto with the destination read at the shutter", () => {
  it("records in the room while it is still active", async () => {
    await joinRoom("room-a");
    await addPhotoAuto(bytes, meta, currentPhotoDestination());
    expect(photoCount(docs[0])).toBe(1);
  });

  it("records nowhere when the room was switched before the save", async () => {
    await joinRoom("room-a");
    const destination = currentPhotoDestination();
    await joinRoom("room-b");
    await expect(addPhotoAuto(bytes, meta, destination)).rejects.toBeInstanceOf(RoomChangedError);
    expect(storageAdd).not.toHaveBeenCalled();
    expect(docs.map(photoCount)).toEqual([0, 0]);
  });

  it("records nowhere when the room was switched during the upload", async () => {
    await joinRoom("room-a");
    let finishUpload = (_cid: string) => {};
    storageAdd.mockReturnValue(new Promise<string>((resolve) => (finishUpload = resolve)));
    const saving = addPhotoAuto(bytes, meta, currentPhotoDestination());
    await vi.waitFor(() => expect(storageAdd).toHaveBeenCalled());
    await joinRoom("room-b");
    finishUpload("dummy-cid");
    await expect(saving).rejects.toBeInstanceOf(RoomChangedError);
    expect(docs.map(photoCount)).toEqual([0, 0]);
  });

  it("does not fall back to the solo album after leaving the room", async () => {
    await joinRoom("room-a");
    const destination = currentPhotoDestination();
    await leaveRoom();
    await expect(addPhotoAuto(bytes, meta, destination)).rejects.toBeInstanceOf(RoomChangedError);
    expect(items.has("tc-travel:solo:photos")).toBe(false);
  });

  it("never shares a solo photo into a room joined afterwards", async () => {
    const destination = currentPhotoDestination();
    await joinRoom("room-a");
    // No IndexedDB in the node runner, so the solo save itself fails here.
    await expect(addPhotoAuto(bytes, meta, destination)).rejects.toThrow("IndexedDB unavailable");
    expect(storageAdd).not.toHaveBeenCalled();
    expect(photoCount(docs[0])).toBe(0);
  });
});
