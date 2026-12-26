// App-private JSON values in mistlib's key-value store. It is local to this
// origin, unlike storage_add/storage_get: mistlib hands a block to any peer
// that knows its CID, so personal data must never go there.
//
// Earlier versions did use storage_add and kept the CID in localStorage under
// `${key}:cid`. Such a value is read from this device only, moved to the
// key-value store, and its blocks are deleted once the copy can be read back.
// Every save left the version before it behind as well; removeOldVersions
// deletes those after the move. While that pointer exists, its content counts
// as current: only a version that had not been updated yet can have written it.
import { storage_kv_delete, storage_kv_get, storage_kv_set } from "@tik-choco/mistlib-web";
import { appendNewById } from "./backup/mergeById";
import { concatBytes, deleteLocalFiles, findLocalFiles, readLocalFile } from "./localBlocks";
import { ensureMistNode } from "./mistNode";

const pointerKey = (key: string) => `${key}:cid`;
/** CID whose value was moved but whose blocks may still have to be deleted. */
const retiredKey = (key: string) => `${key}:cid-retired`;

/** Set once the versions before the moved one are gone too. */
const cleanedKey = (key: string) => `${key}:old-versions-removed`;
/** Where removeOldVersions keeps what only those versions had. */
const archiveKey = (key: string) => `${key}:old-versions`;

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

async function deleteRetired(key: string, cid = localStorage.getItem(retiredKey(key)), verified?: Lists): Promise<void> {
  if (!cid) return;
  try {
    const stillRetired = () => localStorage.getItem(pointerKey(key)) !== cid;
    if (verified && stillRetired()) {
      // The initial move just read this exact value back from private storage.
      await deleteLocalFiles([cid], async () => {
        const archive = await readArchive(key);
        (archive.interrupted ??= {})[cid] = verified;
        await saveArchive(key, archive);
      });
    } else if (stillRetired() && (await findLocalFiles(key)).includes(cid)) {
      await preserveAndDelete(key, [cid], stillRetired);
    }
    localStorage.removeItem(retiredKey(key));
  } catch (error) {
    console.warn(`tc-travel: failed to delete the old copy of "${key}"; retrying on the next start`, error);
  }
}

async function verifyStored(key: string, expected: Uint8Array): Promise<void> {
  const copy = await readBytes(key);
  if (copy?.length !== expected.length || !copy.every((byte, i) => byte === expected[i])) {
    throw new Error(`Saved "${key}" could not be read back`);
  }
}

/** Drops the old copy at `cid`. Throws while that copy still counts as current. */
async function retire(key: string, cid: string, expected: Uint8Array, verified?: Lists): Promise<void> {
  await verifyStored(key, expected);
  if (localStorage.getItem(pointerKey(key)) !== cid) return;
  await deleteRetired(key);
  if (localStorage.getItem(pointerKey(key)) !== cid) return;
  try {
    localStorage.setItem(retiredKey(key), cid);
  } catch {
    // Only needed when the deletion below is interrupted.
  }
  localStorage.removeItem(pointerKey(key));
  localStorage.removeItem(cleanedKey(key)); // whoever wrote this copy left older ones as well
  await deleteRetired(key, cid, verified);
}

async function load(key: string, strict: boolean): Promise<unknown> {
  const entry = await readBytes(key);
  let value = entry ? parse(entry) : null;
  const cid = localStorage.getItem(pointerKey(key));
  if (!cid) {
    await deleteRetired(key);
    return value;
  }
  let original: unknown;
  try {
    const bytes = await readLocalFile(cid, key);
    if (!bytes) throw new Error(`Saved "${key}" is not on this device`);
    original = parse(bytes);
    if (original !== null) value = value === null ? original : combine(original, value);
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
    await retire(key, cid, bytes, value === original ? listsOf(original) : undefined);
  } catch (error) {
    console.warn(`tc-travel: failed to move "${key}"; retrying on the next save or start`, error);
  }
  return value;
}

/** Tabs share the store, and a value can span several entries. */
function exclusive<T>(key: string, run: () => Promise<T>): Promise<T> {
  return navigator.locks ? (navigator.locks.request(`tc-travel:kv:${key}`, run) as Promise<T>) : run();
}

// --- versions before the moved one ---------------------------------------------------

type Lists = [string, unknown[]][];

/** The entries that only older versions had, oldest first, by field of the value
 *  ("list" when the value is itself a list). An entry whose content changed is
 *  there once per content. */
interface Archive {
  entries: Record<string, unknown[]>;
  /** Historical only: the current value may have changed since that check. */
  cids: string[];
  /** A deletion can fail after removing some chunks. Keep the complete lists
   *  for that CID so the next attempt can still compare them with current. */
  interrupted?: Record<string, Lists>;
}

/** The lists in a value; undefined when it holds anything else. */
function listsOf(value: unknown): Lists | undefined {
  if (value === null) return [];
  if (Array.isArray(value)) return [["list", value]];
  if (typeof value !== "object") return undefined;
  const fields = Object.entries(value);
  return fields.every(([, list]) => Array.isArray(list)) ? (fields as Lists) : undefined;
}

async function archiveAndDelete(key: string): Promise<void> {
  const moving = () => localStorage.getItem(pointerKey(key)) || localStorage.getItem(retiredKey(key));
  if (localStorage.getItem(cleanedKey(key)) || moving()) return;

  const versions = await findLocalFiles(key);
  if (versions.length) await preserveAndDelete(key, versions, () => !moving());
  if (!moving()) localStorage.setItem(cleanedKey(key), "1");
}

async function readArchive(key: string): Promise<Archive> {
  const saved = await readBytes(archiveKey(key));
  return (saved ? parse(saved) : { entries: {}, cids: [] }) as Archive;
}

async function saveArchive(key: string, archive: Archive) {
  const bytes = encode(archive);
  await writeBytes(archiveKey(key), bytes);
  await verifyStored(archiveKey(key), bytes);
}

async function preserveAndDelete(key: string, versions: string[], canDelete: () => boolean): Promise<void> {
  const archive = await readArchive(key);
  const current = await readBytes(key);
  const known = new Map<string, unknown>();
  const identity = (field: string, entry: unknown) => `${field}:${JSON.stringify(entry)}`;
  for (const [field, list] of [...(listsOf(current ? parse(current) : null) ?? []), ...Object.entries(archive.entries)]) {
    for (const entry of list) known.set(identity(field, entry), entry);
  }

  const checked = new Map<string, Lists>();
  for (const cid of versions) {
    const bytes = await readLocalFile(cid);
    let lists: ReturnType<typeof listsOf>;
    try {
      lists = bytes ? listsOf(parse(bytes)) : archive.interrupted?.[cid];
    } catch {
      // not a value this app can have stored completely
    }
    if (!lists) {
      console.warn(`tc-travel: an old version of "${key}" is incomplete and stays where it is`);
      continue;
    }
    for (const [field, list] of lists) {
      // Reuse unchanged entries across versions kept for a possible interruption.
      for (const [index, entry] of list.entries()) {
        const id = identity(field, entry);
        if (known.has(id)) {
          list[index] = known.get(id);
        } else {
          known.set(id, entry);
          (archive.entries[field] ??= []).push(entry);
        }
      }
    }
    checked.set(cid, lists);
    if (!archive.cids.includes(cid)) archive.cids.push(cid);
  }

  if (!checked.size) return;
  await saveArchive(key, archive);
  if (!canDelete()) return;
  await deleteLocalFiles([...checked.keys()], async (cid) => {
    (archive.interrupted ??= {})[cid] = checked.get(cid)!;
    await saveArchive(key, archive);
  });
  if (archive.interrupted) {
    for (const cid of checked.keys()) delete archive.interrupted[cid];
    if (!Object.keys(archive.interrupted).length) delete archive.interrupted;
    await saveArchive(key, archive);
  }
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

let cleaning: Promise<void> = Promise.resolve();

/** Deletes the versions of `key` that earlier app versions left as peer-readable
 *  blocks, once its current value has been moved. What only those versions had
 *  is first copied to `${key}:old-versions` in the key-value store and read
 *  back: it may be the last copy of something an earlier failure lost. Never
 *  rejects; a failure deletes nothing that isn't copied and is retried on the
 *  next start. */
export function removeOldVersions(key: string): Promise<void> {
  // One key at a time: two runs would each spare a chunk both are to delete.
  cleaning = cleaning.then(async () => {
    try {
      await ensureMistNode();
      await exclusive("old-versions", () => exclusive(key, () => archiveAndDelete(key)));
    } catch (error) {
      console.warn(`tc-travel: failed to remove old versions of "${key}"; retrying on the next start`, error);
    }
  });
  return cleaning;
}
