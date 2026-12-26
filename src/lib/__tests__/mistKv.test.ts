import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addFakeFile, fakeOpfs } from "./fakeBlocks";

const { storageGet, storageAdd, kvGet, kvSet, kvDelete, ensureNode } = vi.hoisted(() => ({
  storageGet: vi.fn(),
  storageAdd: vi.fn(),
  kvGet: vi.fn(),
  kvSet: vi.fn(),
  kvDelete: vi.fn(),
  ensureNode: vi.fn(),
}));
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_get: storageGet,
  storage_add: storageAdd,
  storage_kv_get: kvGet,
  storage_kv_set: kvSet,
  storage_kv_delete: kvDelete,
}));
vi.mock("../mistNode", () => ({ ensureMistNode: ensureNode }));

const KEY = "tc-travel:solo:pins";
const POINTER = `${KEY}:cid`;
const RETIRED = `${KEY}:cid-retired`;
const MIB = 1024 * 1024;
const entry = (id: string, note = "dummy") => ({ id, note });
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

let kv: Map<string, Uint8Array>;
let values: Map<string, string>;
let blocks: Map<string, Uint8Array>;
let failRead: boolean;
let failRemove: (cid: string) => boolean;

beforeEach(() => {
  vi.resetAllMocks();
  kv = new Map();
  values = new Map();
  blocks = new Map();
  failRead = false;
  failRemove = () => false;
  kvGet.mockImplementation(async (key: string) => kv.get(key));
  kvSet.mockImplementation(async (key: string, data: Uint8Array) => {
    if (data.length > MIB) throw new Error("meta value exceeds 1048576 bytes"); // as mistlib does
    kv.set(key, data.slice());
  });
  kvDelete.mockImplementation(async (key: string) => void kv.delete(key));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  vi.stubGlobal("navigator", {
    storage: fakeOpfs(blocks, (operation, cid) => {
      if (operation === "read" ? failRead : failRemove(cid)) throw new Error("OPFS failure");
    }),
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  // Nothing here may reach the peer-readable store.
  expect(storageAdd).not.toHaveBeenCalled();
  expect(storageGet).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The module as a freshly opened page sees it. */
async function open() {
  vi.resetModules();
  return import("../mistKv");
}

function seedOld(value: unknown, chunkSize?: number): string {
  const cid = addFakeFile(blocks, KEY, JSON.stringify(value), chunkSize);
  values.set(POINTER, cid);
  return cid;
}

function expectMoved(value: unknown) {
  expect(JSON.parse(text(kv.get(KEY)))).toEqual(value);
  expect([...values.keys()]).toEqual([]);
  expect(blocks.size).toBe(0);
}

describe("mistKv", () => {
  it("stores and reads back a value", async () => {
    await (await open()).mistKvSet(KEY, [entry("a")]);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("a")]);
    expect([...values.keys()]).toEqual([]);
  });

  it("resolves to null when nothing is stored", async () => {
    expect(await (await open()).mistKvGet(KEY, true)).toBeNull();
  });

  it("splits a value that is too large for one entry, and cleans up after it shrinks", async () => {
    const { mistKvSet } = await open();
    const large = [entry("a", "あ".repeat(MIB)), entry("b")];
    await mistKvSet(KEY, large);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual(large);
    const larger = [...large, entry("c", "x".repeat(MIB))];
    await mistKvSet(KEY, larger);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual(larger);
    await mistKvSet(KEY, [entry("b")]);
    expect([...kv.keys()]).toEqual([KEY]);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("b")]);
  });

  it("keeps the previous version when writing a large one is cut off", async () => {
    const { mistKvSet } = await open();
    const large = [entry("a", "x".repeat(2 * MIB))];
    await mistKvSet(KEY, large);
    const write = kvSet.getMockImplementation()!;
    let left = 2;
    kvSet.mockImplementation(async (...args) => {
      if (left-- <= 0) throw new Error("disk full");
      return write(...args);
    });
    await expect(mistKvSet(KEY, [...large, entry("b")])).rejects.toThrow("disk full");
    expect(await (await open()).mistKvGet(KEY, true)).toEqual(large);
  });

  it("reports a missing part instead of an empty value", async () => {
    await (await open()).mistKvSet(KEY, [entry("a", "x".repeat(MIB))]);
    kv.delete(`${KEY}:a1`);
    await expect((await open()).mistKvGet(KEY, true)).rejects.toThrow("missing");
  });

  it("does not quote unreadable data in the error", async () => {
    kv.set(KEY, new TextEncoder().encode("dummy-private-note"));
    await expect((await open()).mistKvGet(KEY, true)).rejects.toThrow(/^(?!.*dummy-private-note)/);
  });

  it("keeps what a failed non-strict read could not see, also in later saves", async () => {
    kv.set(KEY, new TextEncoder().encode(JSON.stringify([entry("old")])));
    const { mistKvGet, mistKvSet } = await open();
    kvGet.mockRejectedValueOnce(new Error("unavailable"));
    expect(await mistKvGet(KEY)).toBeNull();
    await mistKvSet(KEY, [entry("new")]);
    await mistKvSet(KEY, []);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("old")]);
  });
});

describe("moving values that an earlier version stored as peer-readable blocks", () => {
  it.each([["one chunk", undefined], ["several chunks", 10]])("moves %s and deletes the blocks", async (_name, chunkSize) => {
    const list = [entry("a", "first"), entry("b", "second")];
    seedOld(list, chunkSize);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual(list);
    expectMoved(list);
  });

  it("moves a value larger than one entry", async () => {
    const list = [entry("a", "x".repeat(2 * MIB))];
    seedOld(list);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual(list);
    expect(blocks.size).toBe(0);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual(list);
  });

  it("leaves the chunk of an empty list, which other files share", async () => {
    seedOld([]);
    const other = addFakeFile(blocks, "tc-travel:solo:diary", "[]");
    values.set("tc-travel:solo:diary:cid", other);
    const { mistKvGet } = await open();
    expect(await mistKvGet(KEY, true)).toEqual([]);
    expect(await mistKvGet("tc-travel:solo:diary", true)).toEqual([]);
  });

  it.each([
    ["the write fails", () => kvSet.mockRejectedValueOnce(new Error("disk full"))],
    ["the copy cannot be read back", () => kvSet.mockImplementationOnce(async () => {})],
  ])("keeps the old copy when %s, and retries on the next start", async (_name, arrange) => {
    const cid = seedOld([entry("a")]);
    arrange();
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("a")]);
    expect(values.get(POINTER)).toBe(cid);
    expect(blocks.size).toBe(2);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("a")]);
    expectMoved([entry("a")]);
  });

  it("finishes a failed move with the next save", async () => {
    seedOld([entry("a")]);
    const { mistKvGet, mistKvSet } = await open();
    kvSet.mockRejectedValueOnce(new Error("disk full"));
    await mistKvGet(KEY, true);
    await mistKvSet(KEY, [entry("b")]);
    expectMoved([entry("b")]);
  });

  it.each(["bafkrei", "bafyrei"])("finishes the deletion on the next start when removing the %s block fails", async (prefix) => {
    const cid = seedOld([entry("a")]);
    failRemove = (name) => name.startsWith(prefix);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("a")]);
    expect(values.has(POINTER)).toBe(false);
    expect(values.get(RETIRED)).toBe(cid);
    failRemove = () => false;
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("a")]);
    expectMoved([entry("a")]);
  });

  it("merges a value that an app version from before the move wrote again", async () => {
    kv.set(KEY, new TextEncoder().encode(JSON.stringify([entry("a", "before"), entry("b")])));
    seedOld([entry("a", "edited"), entry("c")]);
    const merged = [entry("a", "edited"), entry("c"), entry("b")];
    expect(await (await open()).mistKvGet(KEY, true)).toEqual(merged);
    expectMoved(merged);
  });

  it("merges the parts of an object value", async () => {
    kv.set(KEY, new TextEncoder().encode(JSON.stringify({ pins: [entry("a")], diary: [entry("d")] })));
    seedOld({ pins: [entry("b")], photos: [] });
    expect(await (await open()).mistKvGet(KEY, true)).toEqual({
      pins: [entry("b"), entry("a")],
      photos: [],
      diary: [entry("d")],
    });
  });

  it("leaves a pointer that another tab wrote after this one had loaded", async () => {
    const { mistKvGet, mistKvSet } = await open();
    await mistKvGet(KEY, true);
    const cid = seedOld([entry("other-tab")]);
    await mistKvSet(KEY, [entry("this-tab")]);
    expect(values.get(POINTER)).toBe(cid);
    expect(await (await open()).mistKvGet(KEY, true)).toEqual([entry("other-tab"), entry("this-tab")]);
  });

  describe.each([
    ["the blocks are missing", () => blocks.clear()],
    ["the blocks cannot be read", () => { failRead = true; }],
  ])("when %s", (_name, arrange) => {
    it("throws on a strict read and changes nothing", async () => {
      const cid = seedOld([entry("a")]);
      arrange();
      await expect((await open()).mistKvGet(KEY, true)).rejects.toThrow();
      expect(values.get(POINTER)).toBe(cid);
      expect(kv.size).toBe(0);
    });

    it("keeps the pointer through saves after a non-strict read", async () => {
      const cid = seedOld([entry("a")]);
      arrange();
      const { mistKvGet, mistKvSet } = await open();
      expect(await mistKvGet(KEY)).toBeNull();
      await mistKvSet(KEY, [entry("b")]);
      expect(values.get(POINTER)).toBe(cid);
      expect(await (await open()).mistKvGet(KEY)).toEqual([entry("b")]);
    });
  });

  it("recovers the old copy when it becomes readable again", async () => {
    seedOld([entry("a")]);
    failRead = true;
    const { mistKvGet, mistKvSet } = await open();
    await mistKvGet(KEY);
    await mistKvSet(KEY, [entry("b")]);
    failRead = false;
    expect(await (await open()).mistKvGet(KEY)).toEqual([entry("a"), entry("b")]);
    expectMoved([entry("a"), entry("b")]);
  });
});

describe("removing the versions that earlier saves left behind", () => {
  const ARCHIVE = `${KEY}:old-versions`;
  const CLEANED = `${KEY}:old-versions-removed`;
  const addOld = (value: unknown, name = KEY, chunkSize?: number) => addFakeFile(blocks, name, JSON.stringify(value), chunkSize);
  const archived = () => JSON.parse(text(kv.get(ARCHIVE))).entries;

  /** What the app does on start. */
  async function start(key = KEY) {
    const { mistKvGet, removeOldVersions } = await open();
    const value = await mistKvGet(key, true);
    await removeOldVersions(key);
    return value;
  }

  it("deletes them after the move and keeps what only they had, oldest first", async () => {
    addOld([entry("a", "first draft"), entry("lost")]);
    addOld([entry("a", "second draft")]);
    addOld([entry("a", "final")]);
    seedOld([entry("a", "final"), entry("b")]);
    expect(await start()).toEqual([entry("a", "final"), entry("b")]);
    expect(blocks.size).toBe(0);
    expect(archived()).toEqual({ list: [entry("a", "first draft"), entry("lost"), entry("a", "second draft")] });
    expect(JSON.parse(text(kv.get(KEY)))).toEqual([entry("a", "final"), entry("b")]);
  });

  it("keeps the lists of the travel record apart", async () => {
    const journey = "tc-travel:journey";
    kv.set(journey, new TextEncoder().encode(JSON.stringify({ pins: [entry("p")], photos: [], diary: [] })));
    addOld({ pins: [entry("p"), entry("q")], photos: [entry("photo")], diary: [] }, journey);
    await start(journey);
    expect(blocks.size).toBe(0);
    expect(JSON.parse(text(kv.get(`${journey}:old-versions`))).entries).toEqual({ pins: [entry("q")], photos: [entry("photo")] });
  });

  it("leaves photos, other apps, similar names and shared chunks untouched", async () => {
    const same = [entry("same-content")];
    addFakeFile(blocks, "photo-dummy.jpg", "\u00ff dummy image");
    addFakeFile(blocks, "companion-dummy.vrm", "dummy model");
    addFakeFile(blocks, "note-dummy.json", JSON.stringify(same)); // another app, same chunk as an old version
    addOld([entry("d")], "tc-travel:solo:diary");
    addOld([entry("x")], `${KEY}2`);
    addOld([entry("y")], `x${KEY}`);
    addOld([entry("z")], "tc-travel:solo:pin");
    addFakeFile(blocks, "about.txt", `mentions ${KEY}`);
    addFakeFile(blocks, `a long name that contains ${KEY} in it`, "dummy");
    blocks.set("bafyrei" + "a".repeat(52), new Uint8Array()); // a damaged file of unknown origin
    blocks.set("unrelated-file", new TextEncoder().encode(KEY));
    const others = new Map(blocks);

    addOld(same);
    addOld([entry("a")]);
    await start();
    expect(blocks).toEqual(others);
  });

  it("can still read old versions that share a chunk with the moved one", async () => {
    addOld([entry("a", "x".repeat(20)), entry("lost")], KEY, 30);
    seedOld([entry("a", "x".repeat(20)), entry("b")], 30);
    await start();
    expect(archived()).toEqual({ list: [entry("lost")] });
    expect(blocks.size).toBe(0);
  });

  it("runs once, but again after an earlier app version has saved and been moved", async () => {
    addOld([entry("a")]);
    await start();
    expect(values.get(CLEANED)).toBe("1");
    addOld([entry("late")]);
    await start();
    expect(blocks.size).toBe(2);
    seedOld([entry("b")]);
    await start();
    expect(blocks.size).toBe(0);
    expect(archived()).toEqual({ list: [entry("a"), entry("late")] });
  });

  it("deletes nothing while the current value has not been moved", async () => {
    addOld([entry("a")]);
    seedOld([entry("b")]);
    kvSet.mockRejectedValueOnce(new Error("disk full"));
    await start();
    expect(blocks.size).toBe(4);
    expect(kv.has(ARCHIVE)).toBe(false);
    expect(values.has(CLEANED)).toBe(false);
  });

  it.each([
    ["cannot be written", () => kvSet.mockRejectedValueOnce(new Error("disk full"))],
    ["cannot be read back", () => kvSet.mockImplementationOnce(async () => {})],
  ])("deletes nothing when the kept entries %s, and retries on the next start", async (_name, arrange) => {
    addOld([entry("lost")]);
    arrange();
    await start();
    expect(blocks.size).toBe(2);
    expect(values.has(CLEANED)).toBe(false);
    await start();
    expect(blocks.size).toBe(0);
    expect(archived()).toEqual({ list: [entry("lost")] });
  });

  it("deletes nothing when the current value or a version cannot be read", async () => {
    addOld([entry("lost")]);
    const { removeOldVersions } = await open();
    kvGet.mockRejectedValue(new Error("unavailable"));
    await removeOldVersions(KEY);
    kvGet.mockImplementation(async (key: string) => kv.get(key));
    failRead = true;
    await removeOldVersions(KEY);
    expect(blocks.size).toBe(2);
    expect(kv.size).toBe(0);
    expect(values.has(CLEANED)).toBe(false);
  });

  it.each(["previous", "retired", "partially removed retired"])("rechecks the %s version after a failed deletion and an edit", async (kind) => {
    const old = [entry("dummy", "dummy before"), entry("dummy removed")];
    const current = [entry("dummy", "dummy after")];
    addFakeFile(blocks, "dummy-photo.jpg", "dummy photo");
    addOld([entry("dummy other")], "dummy-other-app");
    const others = new Map(blocks);
    const app = await open();
    if (kind === "previous") {
      await app.mistKvSet(KEY, old);
      addOld(old);
    } else {
      seedOld(old);
    }
    const before = new Map(blocks);
    const partial = kind === "partially removed retired";
    failRemove = (cid) => !partial || cid.startsWith("bafyrei");
    expect(await app.mistKvGet(KEY, true)).toEqual(old);
    await app.removeOldVersions(KEY);
    if (partial) expect(blocks.size).toBe(before.size - 1);
    else expect(blocks).toEqual(before);
    const remaining = new Map(blocks);
    await app.mistKvSet(KEY, current);

    failRemove = () => false;
    kvSet.mockImplementationOnce(async () => {}); // write appears successful, read-back fails
    expect(await start()).toEqual(current);
    expect(blocks).toEqual(remaining);
    expect(values.has(CLEANED)).toBe(false);

    expect(await start()).toEqual(current);
    expect(archived().list).toEqual(old);
    expect(blocks).toEqual(others);
    expect(values.get(CLEANED)).toBe("1");
  });

  it.each([
    ["tc-travel:solo:diary", true, "write"],
    [KEY, false, "read-back"],
    ["tc-travel:journey", true, "read-back"],
    ["tc-travel:journey", false, "write"],
  ] as const)("protects %s (retired=%s) through failed snapshot %s, interruption and edit", async (key, retired, failure) => {
    const list = [entry("dummy", "dummy before"), entry("dummy removed")];
    const edited = [entry("dummy", "dummy after")];
    const journey = key === "tc-travel:journey";
    const old = journey ? { pins: list, diary: [entry("dummy diary")] } : list;
    const current = journey ? { pins: edited, diary: [] } : edited;
    const archive = `${key}:old-versions`;
    const cleaned = `${key}:old-versions-removed`;
    const snapshot = () => JSON.parse(text(kv.get(archive)));
    addFakeFile(blocks, "dummy-photo.jpg", "dummy image");
    addFakeFile(blocks, "dummy-other-app", JSON.stringify(old).slice(0, 20));
    const others = new Map(blocks);
    const cid = addOld(old, key, 20);
    if (retired) values.set(`${key}:cid`, cid);
    else await (await open()).mistKvSet(key, old);
    const before = new Map(blocks);

    // Fail only the complete snapshot, even if a delta was already saved.
    const save = kvSet.getMockImplementation()!;
    let rejectSnapshot = true;
    let interrupted = false;
    kvSet.mockImplementation(async (name: string, bytes: Uint8Array) => {
      if (name === archive) {
        if (interrupted) throw new Error("dummy storage offline");
        if (rejectSnapshot && JSON.parse(text(bytes)).interrupted?.[cid]) {
          if (failure === "write") throw new Error("dummy disk full");
          kvGet.mockResolvedValueOnce(new Uint8Array(bytes.length));
        }
      }
      await save(name, bytes);
    });
    expect(await start(key)).toEqual(old);
    expect(blocks).toEqual(before);
    expect(values.has(cleaned)).toBe(false);

    rejectSnapshot = false;
    let removals = 0;
    failRemove = () => {
      interrupted = true; // no further archive writes, including in error handlers
      return ++removals === 2;
    };
    expect(await start(key)).toEqual(old);
    expect(blocks.size).toBe(before.size - 1);
    expect(blocks.has(cid)).toBe(true);
    expect(Object.fromEntries(snapshot().interrupted[cid])).toEqual(journey ? old : { list });
    expect(values.has(cleaned)).toBe(false);

    await (await open()).mistKvSet(key, current);
    interrupted = false;
    failRemove = () => false;
    expect(await start(key)).toEqual(current);
    expect(snapshot().entries).toEqual(journey ? old : { list });
    expect(snapshot().interrupted).toBeUndefined();
    expect(blocks).toEqual(others);
    expect(values.get(cleaned)).toBe("1");
  });

  it("reconciles the snapshot after a restart even if the manifest was already removed", async () => {
    const old = [entry("dummy before")];
    const app = await open();
    await app.mistKvSet(KEY, old);
    const cid = addOld(old);
    failRemove = (name) => {
      if (name === cid) kvSet.mockRejectedValueOnce(new Error("dummy disk full"));
      return false;
    };
    await app.removeOldVersions(KEY);
    expect(blocks.size).toBe(0);
    expect(values.has(CLEANED)).toBe(false);
    await app.mistKvSet(KEY, []);
    expect(await start()).toEqual([]);
    expect(archived().list).toEqual(old);
    expect(JSON.parse(text(kv.get(ARCHIVE))).interrupted).toBeUndefined();
  });

  it("rechecks a partially deleted version and the next one sharing its chunks", async () => {
    const shared = entry("dummy shared", "dummy".repeat(10));
    const first = entry("dummy first");
    const second = entry("dummy second");
    await (await open()).mistKvSet(KEY, [shared, first, second]);
    const cid = addOld([shared, first], KEY, 30);
    addOld([shared, second], KEY, 30);
    failRemove = (name) => name === cid;
    await start();
    expect(values.has(CLEANED)).toBe(false);

    await (await open()).mistKvSet(KEY, []);
    failRemove = () => false;
    expect(await start()).toEqual([]);
    expect(archived().list).toEqual([shared, first, second]);
    expect(JSON.parse(text(kv.get(ARCHIVE))).interrupted).toBeUndefined();
    expect(blocks.size).toBe(0);
  });

  it("does not delete a different file named by a stale retirement marker", async () => {
    values.set(RETIRED, addOld([entry("dummy")], "dummy-other-app"));
    const others = new Map(blocks);
    await start();
    expect(blocks).toEqual(others);
    expect(kv.has(ARCHIVE)).toBe(false);
  });

  it("keeps an unreadable version even when an earlier run recorded its CID", async () => {
    const cid = addOld([entry("dummy")]);
    kv.set(ARCHIVE, new TextEncoder().encode(JSON.stringify({ entries: {}, cids: [cid] })));
    blocks.delete([...blocks.keys()][0]);
    await start();
    expect(blocks.has(cid)).toBe(true);
  });

  it.each(["bafkrei", "bafyrei"])("finishes on the next start when removing a %s block fails", async (prefix) => {
    addOld([entry("lost"), entry("lost too")], KEY, 10);
    let left = 1;
    failRemove = (name) => name.startsWith(prefix) && left-- <= 0;
    addOld([entry("other")]);
    await start();
    expect(blocks.size).toBeGreaterThan(0);
    expect(values.has(CLEANED)).toBe(false);
    failRemove = () => false;
    await start();
    expect(blocks.size).toBe(0);
    expect(archived()).toEqual({ list: [entry("lost"), entry("lost too"), entry("other")] });
  });

  it("leaves a version it cannot keep, because a chunk is missing or it is not a list", async () => {
    addOld([entry("damaged", "x".repeat(20))], KEY, 30);
    blocks.delete([...blocks.keys()][0]);
    addOld("not a list");
    const left = new Map(blocks);
    addOld([entry("a")]);
    await start();
    expect(blocks).toEqual(left);
    expect(archived()).toEqual({ list: [entry("a")] });
  });
});
