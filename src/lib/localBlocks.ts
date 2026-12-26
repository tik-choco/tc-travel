// Reads and deletes files that mistlib stored on this origin, without asking
// peers. mistlib itself has no such call: storage_get announces the CID of a
// missing block to every connected peer.
const BLOCK_DIR = "mistlib-blocks";
const CID = /^baf[a-z2-7]{20,80}$/;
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

/** The block directory and the chunks that the manifest `cid` lists, in order. */
async function openFile(cid: string): Promise<{ dir: FileSystemDirectoryHandle; chunks: string[] } | undefined> {
  if (!CID.test(cid)) return undefined;
  const root = await navigator.storage.getDirectory();
  const dir = await existing(root.getDirectoryHandle(BLOCK_DIR));
  const manifest = dir && (await readBlock(dir, cid));
  if (!dir || !manifest) return undefined;
  return { dir, chunks: new TextDecoder("latin1").decode(manifest).match(CHUNK_CID) ?? [] };
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
}

/** The content of a stored file; undefined when a block of it is not on this device. */
export async function readLocalFile(cid: string): Promise<Uint8Array | undefined> {
  const file = await openFile(cid);
  if (!file?.chunks.length) return undefined;
  const parts: Uint8Array[] = [];
  for (const chunk of file.chunks) {
    const part = await readBlock(file.dir, chunk);
    if (!part) return undefined;
    parts.push(part);
  }
  return concatBytes(parts);
}

/** Deletes a stored file. Can be repeated after a failure: the manifest goes last. */
export async function deleteLocalFile(cid: string): Promise<void> {
  const file = await openFile(cid);
  if (!file) return;
  for (const chunk of new Set(file.chunks)) {
    // Files with the same content share their chunks. An empty list ("[]") is
    // the one content that other files are likely to have too, so it stays.
    const size = (await existing(file.dir.getFileHandle(chunk).then((handle) => handle.getFile())))?.size ?? 0;
    if (size > 2) await existing(file.dir.removeEntry(chunk));
  }
  await existing(file.dir.removeEntry(cid));
}
