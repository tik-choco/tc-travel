// Reads the DID of the family-wide identity record. tc-travel only reads it:
// the apps that own the record write, move and delete it. All lookups stay on
// this device, so the record's CID must never be passed to storage_get, which
// asks connected peers for blocks that are missing here.
import { storage_kv_get } from "@tik-choco/mistlib-web";

/** localStorage key: `kv:<key>` for a record in mistlib's key-value store, or the CID of an older one. */
export const SHARED_DID_POINTER_KEY = "tc-shared-did-identity-cid-v1";
export const SHARED_DID_KV_KEY = "tc-shared-did-identity-v1";
export const SHARED_DID_KV_POINTER = `kv:${SHARED_DID_KV_KEY}`;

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

/** The content of a one-chunk file in mistlib's block store; undefined when a block of it is not on this device. */
async function readLocalFile(cid: string): Promise<Uint8Array | undefined> {
  if (!CID.test(cid)) return undefined;
  const root = await navigator.storage.getDirectory();
  const dir = await existing(root.getDirectoryHandle(BLOCK_DIR));
  const manifest = dir && (await readBlock(dir, cid));
  const chunks = manifest && new TextDecoder("latin1").decode(manifest).match(CHUNK_CID);
  return dir && chunks?.length === 1 ? readBlock(dir, chunks[0]) : undefined;
}

function parseDid(bytes: Uint8Array | undefined): string | undefined {
  if (!bytes) return undefined;
  try {
    const did = (JSON.parse(new TextDecoder().decode(bytes)) as { did?: unknown } | null)?.did;
    return typeof did === "string" && did.startsWith("did:") ? did : undefined;
  } catch {
    // Swallowed, not rethrown: a JSON error message quotes the record.
    return undefined;
  }
}

/** The family DID, or undefined when this device has no valid record. Needs an
 *  initialized node; throws when the storage cannot be read. */
export async function readSharedDid(): Promise<string | undefined> {
  const pointer = localStorage.getItem(SHARED_DID_POINTER_KEY)?.trim();
  if (!pointer) return undefined;
  // The key-value record wins even over a CID pointer, as in the other apps:
  // one that has not been updated yet may have put its own CID back.
  const did = parseDid(await storage_kv_get(SHARED_DID_KV_KEY));
  if (did || pointer === SHARED_DID_KV_POINTER) return did;
  return parseDid(await readLocalFile(pointer));
}
