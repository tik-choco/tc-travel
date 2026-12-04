import * as Y from "yjs";
import type { DiaryEntry, EncounterPin, Member, Photo, RoomMeta } from "../types";
import type { JourneyStore } from "../personal";
import { check, diary, member, natural, pin, roomPhoto, str } from "./schema";
import { appendNewById } from "./mergeById";

const ROOM_ROOTS = new Set(["meta", "members", "pins", "photos", "diary"]);

export function readRoomDoc(update: Uint8Array | null): Y.Doc {
  const doc = new Y.Doc();
  try {
    if (update) Y.applyUpdate(doc, update);
    check(!doc.store.pendingStructs && !doc.store.pendingDs);
    check([...doc.share.keys()].every((name) => ROOM_ROOTS.has(name)));
    // Yjs does not serialize the root type. Reject map entries hidden inside
    // an array (or vice versa), which the typed accessors would skip.
    const roots = new Map<unknown, string>([...doc.share].map(([key, type]) => [type, key]));
    for (const structs of doc.store.clients.values()) {
      for (const item of structs) {
        if (!(item instanceof Y.Item) || item.deleted) continue;
        const root = roots.get(item.parent);
        check(root && (root === "meta" || root === "members") === (item.parentSub !== null));
        check(item.content instanceof Y.ContentAny || item.content instanceof Y.ContentJSON);
      }
    }
    for (const [key, value] of doc.getMap<unknown>("meta")) {
      if (key === "createdAt") natural(value);
      else {
        check(key === "name" || key === "emoji");
        str(value);
      }
    }
    for (const [key, value] of doc.getMap<unknown>("members")) check(member(value).id === key);
    doc.getArray("pins").forEach(pin);
    doc.getArray("photos").forEach(roomPhoto);
    doc.getArray("diary").forEach(diary);
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

export function roomPhotos(doc: Y.Doc): Photo[] {
  return appendNewById([], doc.getArray<Photo>("photos").toArray(), (photo) => photo.id);
}

export function roomJourney(doc: Y.Doc): JourneyStore {
  return {
    pins: doc.getArray<EncounterPin>("pins").toArray(),
    photos: roomPhotos(doc).map(({ cid: _cid, ...photo }) => photo),
    diary: doc.getArray<DiaryEntry>("diary").map(({ text: _text, ...entry }) => entry),
  };
}

function equalValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Repair the visible union after applying Yjs tombstones or concurrent inserts. */
function keepArrayUnion<T extends { id: string }>(array: Y.Array<T>, desired: T[]): void {
  const byId = new Map(desired.map((entry) => [entry.id, entry]));
  const kept = new Set<string>();
  const merged = array.toArray();
  for (let index = merged.length - 1; index >= 0; index--) {
    const entry = merged[index];
    if (kept.has(entry.id) || !equalValue(entry, byId.get(entry.id))) array.delete(index, 1);
    else kept.add(entry.id);
  }
  const missing = desired.filter((entry) => !kept.has(entry.id));
  if (missing.length) array.push(missing);
}

export function mergeRoomUpdate(target: Y.Doc, source: Y.Doc, update: Uint8Array): void {
  const arrays = ["pins", "photos", "diary"].map((key) => {
    const array = target.getArray<{ id: string }>(key);
    const desired = appendNewById(
      appendNewById([], array.toArray(), (entry) => entry.id),
      source.getArray<{ id: string }>(key).toArray(),
      (entry) => entry.id,
    );
    return { array, desired };
  });
  const maps = ["meta", "members"].map((key) => {
    const map = target.getMap<RoomMeta[keyof RoomMeta] | Member>(key);
    const desired = new Map([...source.getMap<RoomMeta[keyof RoomMeta] | Member>(key), ...map]);
    return { map, desired };
  });
  target.transact(() => {
    Y.applyUpdate(target, update);
    for (const { array, desired } of arrays) keepArrayUnion(array, desired);
    for (const { map, desired } of maps) {
      for (const [key, value] of desired) if (!equalValue(map.get(key), value)) map.set(key, value);
    }
  });
}
