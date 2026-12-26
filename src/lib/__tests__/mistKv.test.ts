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
