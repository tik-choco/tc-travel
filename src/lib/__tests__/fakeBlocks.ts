// A stand-in for mistlib's block directory in OPFS, with the layout that
// storage_add leaves: a manifest that lists the CIDs of its chunks.
const encoder = new TextEncoder();
const notFound = () => new DOMException("missing", "NotFoundError");

export function fakeCid(prefix: "bafyrei" | "bafkrei", seed: string): string {
  // base32 of the hex digits is not a real hash; it only has to be unique and well-formed.
  const hex = [...encoder.encode(seed)].reduce((hash, byte) => (hash * 131n + BigInt(byte)) % (1n << 250n), 7n);
  return prefix + [...hex.toString(32).padStart(52, "0")].map((c) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(c, 32)]).join("");
}

/** Stores `text` in `blocks` like storage_add(name) would and returns its CID. */
export function addFakeFile(blocks: Map<string, Uint8Array>, name: string, text: string, chunkSize = 1024 * 1024): string {
  const bytes = encoder.encode(text);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.slice(i, i + chunkSize);
    const cid = fakeCid("bafkrei", new TextDecoder().decode(chunk));
    blocks.set(cid, chunk);
    chunks.push(cid);
  }
  const root = fakeCid("bafyrei", name + chunks.join());
  blocks.set(root, new Uint8Array([0xa3, 0xff, ...encoder.encode(`${name}\0${chunks.join("x;")}`), 0xfe]));
  return root;
}

export function fakeOpfs(blocks: Map<string, Uint8Array>, before: (operation: "read" | "remove", cid: string) => void = () => {}) {
  const directory = {
    getFileHandle: async (cid: string) => {
      before("read", cid);
      const data = blocks.get(cid);
      if (!data) throw notFound();
      return { getFile: async () => ({ size: data.length, arrayBuffer: async () => data.slice().buffer }) };
    },
    removeEntry: async (cid: string) => {
      before("remove", cid);
      if (!blocks.delete(cid)) throw notFound();
    },
  };
  return {
    getDirectory: async () => ({
      getDirectoryHandle: async (name: string) => {
        if (name !== "mistlib-blocks") throw notFound();
        return directory;
      },
    }),
  };
}
