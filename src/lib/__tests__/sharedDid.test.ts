import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getVersion, storageGet, storageAdd, kvGet, kvSet, kvDelete } = vi.hoisted(() => ({
  getVersion: vi.fn(),
  storageGet: vi.fn(),
  storageAdd: vi.fn(),
  kvGet: vi.fn(),
  kvSet: vi.fn(),
  kvDelete: vi.fn(),
}));
vi.mock("@tik-choco/mistlib-web", () => ({
  MistNode: class {
    initialized = false;
    nodeId: string;
    constructor(nodeId: string) { this.nodeId = nodeId; }
    onEvent() {}
    async init() { this.initialized = true; }
  },
  getVersion,
  storage_get: storageGet,
  storage_add: storageAdd,
  storage_kv_get: kvGet,
  storage_kv_set: kvSet,
  storage_kv_delete: kvDelete,
}));

const NODE_ID = "tc-travel:nodeId";
const POINTER = "tc-shared-did-identity-cid-v1";
const KV_KEY = "tc-shared-did-identity-v1";
const KV_POINTER = `kv:${KV_KEY}`;
const MANIFEST = `bafybei${"a".repeat(52)}`;
const CHUNK = `bafkrei${"b".repeat(52)}`;
const DID = "did:key:zDummyShared";

const bytes = (text: string) => new TextEncoder().encode(text);
const record = (did: unknown = DID) => bytes(JSON.stringify({ did, privateKey: "dummy-private-key" }));
const notFound = () => new DOMException("missing", "NotFoundError");

let values: Map<string, string>;
let blocks: Map<string, Uint8Array> | undefined;
let getDirectory: ReturnType<typeof vi.fn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  kvGet.mockResolvedValue(undefined);
  values = new Map([[NODE_ID, "old-node"]]);
  blocks = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  });
  // Handles without any write or remove method: the reader must not need one.
  getDirectory = vi.fn(async () => ({
    getDirectoryHandle: async (name: string) => {
      if (name !== "mistlib-blocks" || !blocks) throw notFound();
      return {
        getFileHandle: async (cid: string) => {
          const data = blocks?.get(cid);
          if (!data) throw notFound();
          return { getFile: async () => new Blob([data as BlobPart]) };
        },
      };
    },
  }));
  vi.stubGlobal("navigator", { storage: { getDirectory } });
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Starts the node and returns its ID. */
async function start(pointer?: string): Promise<string | undefined> {
  if (pointer !== undefined) values.set(POINTER, pointer);
  const { ensureMistNode, currentNodeId } = await import("../mistNode");
  currentNodeId(); // a room may ask before the node exists
  const node = await ensureMistNode();
  expect(node).toMatchObject({ initialized: true, nodeId: values.get(NODE_ID) });
  expect(currentNodeId()).toBe(values.get(NODE_ID));
  // Whatever happened, the shared record is untouched.
  expect(values.get(POINTER)).toBe(pointer);
  for (const call of [storageGet, storageAdd, kvSet, kvDelete]) expect(call).not.toHaveBeenCalled();
  expect(JSON.stringify([...values])).not.toContain("dummy-private-key");
  return values.get(NODE_ID);
}

function storeOldRecord(content = record()): void {
  blocks = new Map([
    [MANIFEST, new Uint8Array([0xff, 0x00, ...bytes(CHUNK), 0xfe])],
    [CHUNK, content],
  ]);
}

describe("adopting the shared family DID", () => {
  it("reads the key-value record behind a kv: pointer", async () => {
    kvGet.mockResolvedValue(record());
    expect(await start(KV_POINTER)).toBe(DID);
    expect(kvGet).toHaveBeenCalledWith(KV_KEY);
    expect(getDirectory).not.toHaveBeenCalled();
  });

  it("reads an old CID record from this device", async () => {
    storeOldRecord();
    expect(await start(MANIFEST)).toBe(DID);
  });

  it("prefers the key-value record over an old CID", async () => {
    storeOldRecord(record("did:key:zDummyOld"));
    kvGet.mockResolvedValue(record());
    expect(await start(MANIFEST)).toBe(DID);
  });

  it.each([
    ["the block directory", () => { blocks = undefined; }],
    ["the manifest", () => {}],
    ["the chunk", () => { storeOldRecord(); blocks?.delete(CHUNK); }],
  ])("keeps the node ID when %s of an old CID is not on this device", async (_name, arrange) => {
    arrange();
    expect(await start(MANIFEST)).toBe("old-node");
    expect(getDirectory).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", bytes("dummy-private-key")],
    ["null", bytes("null")],
    ["a missing DID", bytes("{}")],
    ["a non-string DID", record(1)],
    ["a DID of another form", record("not-a-did")],
  ])("ignores a broken record: %s", async (_name, content) => {
    kvGet.mockResolvedValue(content);
    expect(await start(KV_POINTER)).toBe("old-node");
    kvGet.mockResolvedValue(undefined);
    storeOldRecord(content);
    vi.resetModules();
    expect(await start(MANIFEST)).toBe("old-node");
    expect(JSON.stringify(warn.mock.calls.map((call: unknown[]) => call.map(String)))).not.toContain("dummy-private-key");
  });

  it("keeps the node ID when the key-value record is missing", async () => {
    expect(await start(KV_POINTER)).toBe("old-node");
  });

  it("keeps the node ID when the pointer has an unknown form", async () => {
    expect(await start("kv:something-else")).toBe("old-node");
    expect(getDirectory).not.toHaveBeenCalled();
  });

  it("keeps the node ID when the storage cannot be read", async () => {
    storeOldRecord();
    kvGet.mockRejectedValue(new Error("unavailable"));
    expect(await start(MANIFEST)).toBe("old-node");
    kvGet.mockResolvedValue(undefined);
    getDirectory.mockRejectedValue(new Error("unavailable"));
    vi.resetModules();
    expect(await start(MANIFEST)).toBe("old-node");
  });

  it("reads nothing without a pointer", async () => {
    expect(await start()).toBe("old-node");
    expect(kvGet).not.toHaveBeenCalled();
  });

  it("loads the engine before reading the key-value store", async () => {
    kvGet.mockResolvedValue(record());
    await start(KV_POINTER);
    expect(getVersion.mock.invocationCallOrder[0]).toBeLessThan(kvGet.mock.invocationCallOrder[0]);
  });

  it("follows a shared DID that was replaced, after one reload", async () => {
    values.set(NODE_ID, "did:key:zDummyReplaced");
    kvGet.mockResolvedValue(record());
    expect(await start(KV_POINTER)).toBe(DID);
  });

  it.each([
    ["is missing", () => {}],
    ["is broken", () => { kvGet.mockResolvedValue(bytes("{")); }],
    ["cannot be read", () => { kvGet.mockRejectedValue(new Error("unavailable")); }],
  ])("keeps the DID in use when the shared record %s", async (_name, arrange) => {
    values.set(NODE_ID, "did:key:zDummyCurrent");
    arrange();
    expect(await start(KV_POINTER)).toBe("did:key:zDummyCurrent");
  });
});
