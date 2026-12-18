// Minimal content-addressed "KV" shim over mistlib's storage_add/storage_get.
//
// The storage remediation plan (see docs/INTEGRATION.md /
// protocol/docs/data-contracts) calls for large or ever-growing app-private
// data to move off localStorage into mistlib's OPFS-backed storage_kv_set/
// storage_kv_get/storage_kv_delete. The npm wrapper @tik-choco/mistlib-web
// does not export those yet — only
// the CID-addressed storage_add/storage_get. Until it does, "KV" is simulated
// on top of that: every write re-storage_add's the full value and keeps only
// the returned CID (a few dozen bytes) in localStorage under `${key}:cid`.
// Swap this module's internals for the real storage_kv_* calls once mistlib
// ships them; callers (mistKvSet/mistKvGet/mistKvDelete) shouldn't need to change.
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { ensureMistNode } from "./mistNode";

function pointerKey(key: string): string {
  return `${key}:cid`;
}

/** Stores `value` (JSON-serialized) into mistlib storage and updates the
 *  localStorage pointer to its cid. Throws on failure — callers decide how to
 *  handle a failed persist (typically: keep the in-memory copy, warn, retry
 *  next write). */
export async function mistKvSet(key: string, value: unknown, strict = false): Promise<void> {
  await ensureMistNode();
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const cid = await storage_add(key, bytes);
  // Small (~60 byte) pointer write — still quota-guarded per the app-wide rule.
  try {
    localStorage.setItem(pointerKey(key), cid);
  } catch (error) {
    if (strict) throw error;
    console.warn(`tc-travel: failed to persist mistKv pointer for "${key}"`, error);
  }
}

/** Resolves the current value for `key`, or null if there's no pointer yet.
 *  A failed read also resolves to null unless `strict`, which throws instead so
 *  the caller can't mistake unreadable data for "nothing stored" and overwrite it. */
export async function mistKvGet<T>(key: string, strict = false): Promise<T | null> {
  try {
    const cid = localStorage.getItem(pointerKey(key));
    if (!cid) return null;
    await ensureMistNode();
    const raw = await storage_get(cid);
    const text = new TextDecoder().decode(new Uint8Array(raw));
    return JSON.parse(text) as T;
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}

/** Drops the local pointer (the mistlib-side blob is simply orphaned — this
 *  shim has no delete primitive to call, same as real storage_kv_delete would
 *  eventually need). */
export function mistKvDeletePointer(key: string): void {
  try {
    localStorage.removeItem(pointerKey(key));
  } catch {
    // best-effort
  }
}
