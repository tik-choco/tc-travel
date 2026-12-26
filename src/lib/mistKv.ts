// App-private JSON values in mistlib's key-value store. It is local to this
// origin, unlike storage_add/storage_get: mistlib hands a block to any peer
// that knows its CID, so personal data must never go there.
//
// Earlier versions did use storage_add and kept the CID in localStorage under
// `${key}:cid`. Such a value is read from this device only, moved to the
// key-value store, and its blocks are deleted once the copy can be read back.
// While that pointer exists, its content counts as current: only a version
// that had not been updated yet can have written it.
import { storage_kv_delete, storage_kv_get, storage_kv_set } from "@tik-choco/mistlib-web";
import { appendNewById } from "./backup/mergeById";
import { concatBytes, deleteLocalFile, readLocalFile } from "./localBlocks";
import { ensureMistNode } from "./mistNode";

const pointerKey = (key: string) => `${key}:cid`;
/** CID whose value was moved but whose blocks may still have to be deleted. */
const retiredKey = (key: string) => `${key}:cid-retired`;

/** Keys whose last load failed; the caller may be working on an empty value. */
const unread = new Set<string>();
/** What such a key turned out to hold, kept in every later write of this session. */
const recovered = new Map<string, unknown>();
/** The old CIDs whose content this session has taken over. */
const takenOver = new Map<string, string>();

// --- bytes in the key-value store ----------------------------------------------

/** mistlib rejects larger entries. */
const MAX_ENTRY_BYTES = 1024 * 1024;

/** Stored under the key itself when the value is too large for one entry. The
 *  parts of the next version go to the other slot, so the current ones stay
 *  intact until this record points away from them. */
interface PartsRecord {
  mistKvParts: number;
  slot: "a" | "b";
}

const partKey = (key: string, slot: string, index: number) => `${key}:${slot}${index}`;

function parsePartsRecord(bytes: Uint8Array | undefined): PartsRecord | undefined {
  if (!bytes || bytes.length > 100) return undefined;
  const record = parse(bytes) as PartsRecord | null;
  return typeof record?.mistKvParts === "number" ? record : undefined;
}

async function readBytes(key: string): Promise<Uint8Array | undefined> {
  const entry = (await storage_kv_get(key)) ?? undefined;
  const record = parsePartsRecord(entry);
  if (!record) return entry;
  const parts: Uint8Array[] = [];
  for (let i = 0; i < record.mistKvParts; i++) {
    const part = await storage_kv_get(partKey(key, record.slot, i));
    if (!part) throw new Error(`Part of the saved "${key}" is missing`);
    parts.push(part);
  }
  return concatBytes(parts);
}

async function writeBytes(key: string, bytes: Uint8Array): Promise<void> {
  const previous = parsePartsRecord((await storage_kv_get(key)) ?? undefined);
  if (bytes.length <= MAX_ENTRY_BYTES) {
    await storage_kv_set(key, bytes);
  } else {
    const slot = previous?.slot === "a" ? "b" : "a";
    const count = Math.ceil(bytes.length / MAX_ENTRY_BYTES);
    for (let i = 0; i < count; i++) {
      await storage_kv_set(partKey(key, slot, i), bytes.slice(i * MAX_ENTRY_BYTES, (i + 1) * MAX_ENTRY_BYTES));
    }
    await storage_kv_set(key, encode({ mistKvParts: count, slot } satisfies PartsRecord));
  }
  for (let i = 0; i < (previous?.mistKvParts ?? 0); i++) {
    await storage_kv_delete(partKey(key, previous!.slot, i)).catch(() => {}); // unused either way
  }
}

// --- values ---------------------------------------------------------------------

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

function parse(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("Saved value is not valid JSON"); // the original message quotes the value
  }
}

/** Everything in `current`, plus the entries that only `other` has. */
function combine(current: unknown, other: unknown): unknown {
  if (Array.isArray(current) && Array.isArray(other)) {
    return appendNewById(current as { id: string }[], other as { id: string }[], (entry) => entry.id);
  }
  if (current && other && typeof current === "object" && typeof other === "object" && !Array.isArray(current) && !Array.isArray(other)) {
    const result: Record<string, unknown> = { ...other };
    for (const [name, value] of Object.entries(current)) {
      result[name] = name in result ? combine(value, result[name]) : value;
    }
    return result;
  }
  throw new Error("Saved values have different shapes");
}

// --- moving values written by earlier versions ------------------------------------

async function deleteRetired(key: string, cid = localStorage.getItem(retiredKey(key))): Promise<void> {
  if (!cid) return;
  try {
    if (localStorage.getItem(pointerKey(key)) !== cid) await deleteLocalFile(cid);
    localStorage.removeItem(retiredKey(key));
  } catch (error) {
    console.warn(`tc-travel: failed to delete the old copy of "${key}"; retrying on the next start`, error);
  }
}

/** Drops the old copy at `cid`. Throws while that copy still counts as current. */
async function retire(key: string, cid: string, expected: Uint8Array): Promise<void> {
  const copy = await readBytes(key);
  if (copy?.length !== expected.length || !copy.every((byte, i) => byte === expected[i])) {
    throw new Error(`Saved "${key}" could not be read back`);
  }
  if (localStorage.getItem(pointerKey(key)) !== cid) return;
  await deleteRetired(key);
  try {
    localStorage.setItem(retiredKey(key), cid);
  } catch {
    // Only needed when the deletion below is interrupted.
  }
  localStorage.removeItem(pointerKey(key));
  await deleteRetired(key, cid);
}

async function load(key: string, strict: boolean): Promise<unknown> {
  const entry = await readBytes(key);
  let value = entry ? parse(entry) : null;
  const cid = localStorage.getItem(pointerKey(key));
  if (!cid) {
    await deleteRetired(key);
    return value;
  }
  try {
    const bytes = await readLocalFile(cid);
    if (!bytes) throw new Error(`Saved "${key}" is not on this device`);
    const old = parse(bytes);
    if (old !== null) value = value === null ? old : combine(old, value);
  } catch (error) {
    if (strict) throw error;
    // The pointer stays, so the next start tries again.
    console.warn(`tc-travel: failed to read the old copy of "${key}"`, error);
    return value;
  }
  takenOver.set(key, cid);
  try {
    const bytes = encode(value);
    await writeBytes(key, bytes);
    await retire(key, cid, bytes);
  } catch (error) {
    console.warn(`tc-travel: failed to move "${key}"; retrying on the next save or start`, error);
  }
  return value;
}

/** Tabs share the store, and a value can span several entries. */
function exclusive<T>(key: string, run: () => Promise<T>): Promise<T> {
  return navigator.locks ? (navigator.locks.request(`tc-travel:kv:${key}`, run) as Promise<T>) : run();
}

// --- API --------------------------------------------------------------------------

/** Stores `value` (JSON-serialized). Throws when it isn't stored — callers
 *  decide how to handle a failed persist (typically: keep the in-memory copy,
 *  warn, retry next write). */
export async function mistKvSet(key: string, value: unknown): Promise<void> {
  await ensureMistNode();
  await exclusive(key, async () => {
    if (unread.has(key)) {
      recovered.set(key, await load(key, false));
      unread.delete(key);
    }
    const stored = recovered.get(key) ?? null;
    const bytes = encode(stored === null ? value : combine(value, stored));
    await writeBytes(key, bytes);
    const cid = localStorage.getItem(pointerKey(key));
    if (cid && cid === takenOver.get(key)) await retire(key, cid, bytes);
  });
}

/** Resolves the current value for `key`, or null if nothing is stored.
 *  A failed read also resolves to null unless `strict`, which throws instead so
 *  the caller can't mistake unreadable data for "nothing stored". Even then a
 *  later mistKvSet keeps the entries that could not be read here. */
export async function mistKvGet<T>(key: string, strict = false): Promise<T | null> {
  try {
    await ensureMistNode();
    const value = await exclusive(key, () => load(key, strict));
    unread.delete(key);
    recovered.delete(key);
    return value as T | null;
  } catch (error) {
    if (strict) throw error;
    console.warn(`tc-travel: failed to read "${key}"`, error);
    unread.add(key);
    return null;
  }
}
