// Reads and deletes files that mistlib stored on this origin, without asking
// peers. mistlib itself has no such call: storage_get announces the CID of a
// missing block to every connected peer.
const BLOCK_DIR = "mistlib-blocks";
const CID = /^baf[a-z2-7]{20,80}$/;
/** A CIDv1 of DAG-CBOR with SHA-256, as storage_add returns for a manifest. */
const MANIFEST_CID = /^bafyrei[a-z2-7]{52}$/;
/** A CIDv1 of raw bytes with SHA-256, as a manifest lists its chunks. */
const CHUNK_CID = /bafkrei[a-z2-7]{52}/g;

/** Undefined only when the entry does not exist; any other failure is thrown. */
async function existing<T>(entry: Promise<T>): Promise<T | undefined> {
  try {
    return await entry;
  } catch (error) {
    if ((error as DOMException | undefined)?.name === "NotFoundError") return undefined;
    throw error;
  }
}

async function readBlock(dir: FileSystemDirectoryHandle, cid: string): Promise<Uint8Array | undefined> {
  const file = await existing(dir.getFileHandle(cid).then((handle) => handle.getFile()));
  return file && new Uint8Array(await file.arrayBuffer());
}

async function openBlockDir(): Promise<FileSystemDirectoryHandle | undefined> {
  const root = await navigator.storage.getDirectory();
  return existing(root.getDirectoryHandle(BLOCK_DIR));
}

/** The chunks that a manifest lists, in order. */
const listedChunks = (manifest: Uint8Array): string[] =>
  new TextDecoder("latin1").decode(manifest).match(CHUNK_CID) ?? [];

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
}

/** The content of a stored file, if all blocks are local and the requested name matches. */
export async function readLocalFile(cid: string, name?: string): Promise<Uint8Array | undefined> {
  const dir = (name ? MANIFEST_CID : CID).test(cid) ? await openBlockDir() : undefined;
  const manifest = dir && (await readBlock(dir, cid));
  if (manifest && name && !manifestStart(name).every((byte, i) => byte === manifest[i])) return undefined;
  const chunks = manifest ? listedChunks(manifest) : [];
  if (!dir || !chunks.length) return undefined;
  const parts: Uint8Array[] = [];
  for (const chunk of chunks) {
    const part = await readBlock(dir, chunk);
    if (!part) return undefined;
    parts.push(part);
  }
  return concatBytes(parts);
}

/** Start of the DAG-CBOR manifest that storage_add(name) writes: a map of name, size, chunks. */
function manifestStart(name: string): Uint8Array {
  const text = new TextEncoder().encode(name);
  if (text.length > 23) throw new Error("Name is too long for a one-byte CBOR header");
  const field = (word: string) => [0x60 + word.length, ...new TextEncoder().encode(word)];
  return new Uint8Array([0xa3, ...field("name"), 0x60 + text.length, ...text, ...field("size")]);
}

/** CIDs of the files stored under exactly `name`, oldest first. */
export async function findLocalFiles(name: string): Promise<string[]> {
  const start = manifestStart(name);
  const dir = await openBlockDir();
  if (!dir) return [];
  const found: { cid: string; at: number }[] = [];
  for (const cid of await manifestCids(dir)) {
    const file = await existing(dir.getFileHandle(cid).then((handle) => handle.getFile()));
    if (!file) continue;
    const bytes = new Uint8Array(await file.slice(0, start.length).arrayBuffer());
    if (bytes.length === start.length && start.every((byte, i) => byte === bytes[i])) {
      found.push({ cid, at: file.lastModified });
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ cid }) => cid);
}

async function manifestCids(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const cids: string[] = [];
  for await (const cid of dir.keys()) if (MANIFEST_CID.test(cid)) cids.push(cid);
  return cids;
}

/** Deletes stored files, except chunks that any other file on this origin
 *  lists too: equal content has equal CIDs, whichever app stored it. Can be
 *  repeated after a failure, because each manifest goes after its chunks. */
export async function deleteLocalFiles(cids: string[], onPartial: (cid: string) => Promise<void>): Promise<void> {
  const dir = await openBlockDir();
  if (!dir) return;
  const doomed = new Map<string, string[]>();
  for (const cid of cids) {
    const manifest = CID.test(cid) ? await readBlock(dir, cid) : undefined;
    if (manifest) doomed.set(cid, listedChunks(manifest));
  }
  if (!doomed.size) return;
  // Delete a shared chunk with its last owner. If deletion stops partway,
  // every file after the interrupted one must still be readable on retry.
  const lastOwner = new Map<string, string>();
  for (const [cid, chunks] of doomed) {
    for (const chunk of chunks) lastOwner.set(chunk, cid);
  }
  for (const cid of await manifestCids(dir)) {
    if (doomed.has(cid)) continue;
    const manifest = await readBlock(dir, cid);
    if (manifest) for (const chunk of listedChunks(manifest)) lastOwner.delete(chunk);
  }
  for (const [cid, chunks] of doomed) {
    let removedChunk = false;
    try {
      for (const chunk of new Set(chunks)) {
        if (lastOwner.get(chunk) !== cid) continue;
        // An empty list ("[]") is content that another tab may be storing right
        // now, and it says nothing about anyone, so it stays.
        const size = (await existing(dir.getFileHandle(chunk).then((handle) => handle.getFile())))?.size ?? 0;
        if (size > 2) {
          await existing(dir.removeEntry(chunk));
          removedChunk = true;
        }
      }
      await existing(dir.removeEntry(cid));
    } catch (error) {
      if (removedChunk) await onPartial(cid);
      throw error;
    }
  }
}
