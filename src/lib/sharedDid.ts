// Reads the DID of the family-wide identity record. tc-travel only reads it:
// the apps that own the record write, move and delete it. All lookups stay on
// this device, so the record's CID must never be passed to storage_get, which
// asks connected peers for blocks that are missing here.
import { getVersion, storage_kv_get } from "@tik-choco/mistlib-web";
import { readLocalFile } from "./localBlocks";

/** localStorage key: `kv:<key>` for a record in mistlib's key-value store, or the CID of an older one. */
export const SHARED_DID_POINTER_KEY = "tc-shared-did-identity-cid-v1";
export const SHARED_DID_KV_KEY = "tc-shared-did-identity-v1";
export const SHARED_DID_KV_POINTER = `kv:${SHARED_DID_KV_KEY}`;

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

/** The family DID, or undefined when this device has no valid record. Works
 *  before the node exists; throws when the storage cannot be read. */
export async function readSharedDid(): Promise<string | undefined> {
  const pointer = localStorage.getItem(SHARED_DID_POINTER_KEY)?.trim();
  if (!pointer) return undefined;
  await getVersion(); // loads the engine, which the key-value store needs but a node is not
  // The key-value record wins even over a CID pointer, as in the other apps:
  // one that has not been updated yet may have put its own CID back.
  const did = parseDid(await storage_kv_get(SHARED_DID_KV_KEY));
  if (did || pointer === SHARED_DID_KV_POINTER) return did;
  return parseDid(await readLocalFile(pointer));
}
