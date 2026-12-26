import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Card, DiaryEntry, EncounterPin, Photo, Profile } from "../types";
import type { LocalPhoto } from "../local/localMemories";
import type { PhotoKey } from "./storage";

const { kv } = vi.hoisted(() => ({ kv: new Map<string, unknown>() }));
vi.mock("../mistKv", () => ({
  mistKvGet: async (key: string) => structuredClone(kv.get(key) ?? null),
  mistKvSet: async (key: string, value: unknown) => { kv.set(key, structuredClone(value)); },
  removeOldVersions: async () => {},
}));

afterEach(() => vi.unstubAllGlobals());

const geo = { lat: 35, lng: 139, countryCode: "jp" };
const profile: Profile = {
  id: "old-profile", name: "Mio", color: "#b83", avatarEmoji: "🧭", language: "ja", theme: "dark", cardMessage: "Safe travels",
};
const pin: EncounterPin = { id: "solo-pin", by: profile.id, at: 100, ...geo, title: "Tokyo", companions: ["Aki"], note: "Rainy" };
const diary: DiaryEntry = { id: "solo-diary", by: profile.id, at: 101, title: "Day one", text: "We found a trail.", mood: "merry", geo };
const card: Card = { id: "card-from-aki", name: "Aki", color: "#222", avatarEmoji: "🐈", message: "See you!", at: 102, receivedAt: 103 };
const soloPhoto: LocalPhoto = { id: "solo-photo", at: 105, caption: "Trail", geo, width: 20, height: 12, arShot: false };
const linkedPhoto = { ...soloPhoto, id: "linked-photo" };
const linkedDriveId = "file-travel-linked-photo";
const roomPhoto: Photo = { ...soloPhoto, id: "room-photo", cid: "room-photo-cid", by: profile.id };
const sharedPin = { ...pin, id: "room-pin" };
const sharedDiary = { ...diary, id: "room-diary" };
const historicalPin = { ...pin, id: "historical-pin" };
const jpg = new Uint8Array([255, 216, 255, 217]);
const room = { roomId: "room-a", name: "Tokyo trip", lastOpened: 108 };
const otherRoom = { roomId: "room-b", name: "Osaka trip", lastOpened: 109 };

function createRoom(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap("meta").set("name", room.name);
  doc.getMap("members").set(profile.id, { id: profile.id, name: profile.name, joinedAt: 1, color: profile.color, avatarEmoji: profile.avatarEmoji });
  doc.getArray("pins").push([sharedPin]);
  doc.getArray("diary").push([sharedDiary]);
  doc.getArray("photos").push([roomPhoto]);
  return doc;
}

async function device() {
  vi.resetModules();
  kv.clear();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  const docs = new Map<string, Uint8Array>();
  const images = new Map<string, Uint8Array>();
  const refs = new Map<string, string>();
  const drive = new Map<string, Uint8Array>();
  const { __setBackupStorageForTest } = await import("./storage");
  const { getExportedPhotoFileId } = await import("../drive/export");
  const readImage = async (photo: PhotoKey) => images.get(photo.cid ?? photo.id) ?? null;
  __setBackupStorageForTest({
    readRoom: async (id) => docs.get(id) ?? null,
    mergeRoom: async (id, merge) => {
      const update = merge(docs.get(id) ?? null);
      docs.set(id, update);
      return update;
    },
    readImage,
    readCachedImage: readImage,
    writeImage: async (photo, bytes) => { images.set(photo.cid ?? photo.id, bytes); },
    getDriveFileId: async (id) => getExportedPhotoFileId(id) ?? refs.get(id) ?? null,
    rememberDriveFile: async (id, fileId) => { refs.set(id, fileId); },
    driveReader: async () => async (id) => drive.get(id) ?? null,
  });
  return {
    values, docs, images, refs, drive,
    put: (key: string, value: unknown) => values.set(`tc-travel:${key}`, JSON.stringify(value)),
    build: (await import("./export")).buildBackupBundle,
    serialize: (await import("./file")).serializeBackup,
    restore: (await import("./restore")).restoreBackup,
    personal: await import("../personal"),
    solo: await import("../local/localMemories"),
    cards: await import("../cards"),
    snapshot: () => structuredClone({ values, docs, images, refs, kv }),
  };
}

async function source(doc = createRoom()) {
  const state = await device();
  state.put("profile", profile);
  state.put("joinedRooms", [room, otherRoom]);
  state.put("streak", { lastActiveDay: "2026-12-03", count: 5, longest: 12 });
  state.put("cards", [card]);
  state.values.set("tc-travel:onboarding-done", "1");
  state.put("solo:photos", [soloPhoto, linkedPhoto]);
  state.put("driveExport", { folderId: "folder-private", passphrase: "drive-secret", files: [{ id: linkedDriveId, lastCid: "encrypted-file" }] });
  state.images.set(soloPhoto.id, jpg);
  state.images.set(roomPhoto.cid, jpg);
  kv.set("tc-travel:solo:pins", [pin]);
  kv.set("tc-travel:solo:diary", [diary]);
  kv.set("tc-travel:journey", { pins: [historicalPin], photos: [], diary: [] });
  state.docs.set(room.roomId, Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return state;
}

function applyRoom(update: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  return doc;
}

describe("travelogue backup", () => {
  it("restores personal records, inline and drive photos, and a room into a fresh device", async () => {
    const from = await source();
    const bundle = await from.build({ scope: "all" });
    expect(bundle).toMatchObject({ format: "tc-travel-backup", version: 1, scope: "all" });
    expect(bundle.scope === "all" && bundle.personal.solo.photos.map(({ image }) => image)).toEqual([
      { base64: "/9j/2Q==" }, { ref: { fileId: linkedDriveId } },
    ]);
    const file = await from.serialize(bundle);
    const to = await device();
    to.drive.set(linkedDriveId, jpg);
    expect(await to.restore(file)).toEqual({ ok: true, summary: { rooms: 2, pins: 2, diary: 2, photos: 3, cards: 1, missingPhotos: 0 } });
    expect(to.personal.getProfile()).toMatchObject(profile);
    expect(to.personal.getJoinedRooms()).toEqual([room, otherRoom]);
    expect(await to.personal.readPersonalForBackup()).toMatchObject({
      streak: { count: 5, longest: 12 }, journey: { pins: [historicalPin, sharedPin] },
    });
    expect(to.solo.localSnapshot()).toEqual({ pins: [pin], diary: [diary], photos: [soloPhoto, linkedPhoto] });
    expect(to.cards.getCards()).toEqual([card]);
    expect(to.values.get("tc-travel:onboarding-done")).toBe("1");
    expect(to.images.get(soloPhoto.id)).toEqual(jpg);
    expect(to.images.get(linkedPhoto.id)).toEqual(jpg);
    expect(to.images.get(roomPhoto.cid)).toEqual(jpg);
    expect(to.docs.has(otherRoom.roomId)).toBe(false);
    const restored = applyRoom(to.docs.get(room.roomId)!);
    expect(restored.getMap("meta").get("name")).toBe(room.name);
    expect(restored.getArray("diary").toArray()).toEqual([sharedDiary]);
    expect(restored.getArray("photos").toArray()).toEqual([roomPhoto]);
    restored.destroy();
  });

  it("can restore the same backup twice without changing stored data or duplicating records", async () => {
    const from = await source();
    const file = await from.serialize(await from.build({ scope: "all" }));
    const to = await device();
    to.drive.set(linkedDriveId, jpg);
    expect((await to.restore(file)).ok).toBe(true);
    const saved = to.snapshot();
    expect((await to.restore(file)).ok).toBe(true);
    expect(to.snapshot()).toEqual(saved);
  });

  it("merges into existing records and preserves a room diary despite an incoming Yjs deletion", async () => {
    const sourceDoc = createRoom();
    const targetDoc = applyRoom(Y.encodeStateAsUpdate(sourceDoc));
    sourceDoc.getArray("diary").delete(0, 1);
    const duplicatePin = { ...pin, id: "duplicate-pin" };
    sourceDoc.getArray("pins").push([duplicatePin]);
    const targetPin = { ...pin, id: "another-room-pin" };
    const keptDuplicatePin = { ...duplicatePin, title: "Target room title" };
    targetDoc.getArray("pins").push([targetPin, keptDuplicatePin]);
    const targetUpdate = Y.encodeStateAsUpdate(targetDoc);
    targetDoc.destroy();
    const from = await source(sourceDoc);
    const file = await from.serialize(await from.build({ scope: "all" }));
    const to = await device();
    const editedPin = { ...pin, title: "Destination pin" };
    const anotherCard = { ...card, id: "another-card" };
    to.put("profile", { ...profile, id: "new-profile", name: "New name", cardMessage: "", language: "en" });
    to.put("cards", [{ ...card, message: "Keep this" }, anotherCard]);
    to.put("joinedRooms", [{ ...room, name: "Local title", lastOpened: 110 }]);
    to.put("streak", { lastActiveDay: "2026-12-04", count: 1, longest: 2 });
    kv.set("tc-travel:solo:pins", [editedPin]);
    to.docs.set(room.roomId, targetUpdate);
    expect((await to.restore(file)).ok).toBe(true);
    expect(to.personal.getProfile()).toMatchObject({ id: "new-profile", name: "New name", cardMessage: profile.cardMessage, language: "en" });
    expect((await to.personal.readPersonalForBackup()).streak).toEqual({ lastActiveDay: "2026-12-04", count: 6, longest: 12 });
    expect(to.personal.getJoinedRooms()).toEqual([{ ...room, name: "Local title", lastOpened: 110 }, otherRoom]);
    expect(to.cards.getCards()).toEqual([{ ...card, message: "Keep this" }, anotherCard]);
    expect(to.solo.localSnapshot().pins).toEqual([editedPin]);
    expect(to.solo.localSnapshot().diary).toEqual([diary]);
    const restored = applyRoom(to.docs.get(room.roomId)!);
    expect(restored.getArray("diary").toArray()).toEqual([sharedDiary]);
    expect(restored.getArray("pins").toArray()).toEqual([sharedPin, targetPin, keptDuplicatePin]);
    restored.destroy();
    const saved = to.snapshot();
    expect((await to.restore(file)).ok).toBe(true);
    expect(to.snapshot()).toEqual(saved);
  });

  it("exports one joined room and restores its journey without importing personal data", async () => {
    const from = await source();
    const bundle = await from.build({ scope: "room", roomId: room.roomId });
    expect(bundle).toMatchObject({ scope: "room", roomId: room.roomId, rooms: [{ room }] });
    expect(bundle).not.toHaveProperty("personal");
    const to = await device();
    expect((await to.restore(await from.serialize(bundle))).ok).toBe(true);
    expect(to.personal.getJoinedRooms()).toEqual([room]);
    expect(to.docs.has(otherRoom.roomId)).toBe(false);
    expect((await to.personal.readPersonalForBackup()).journey).toMatchObject({ pins: [sharedPin] });
    expect(to.personal.getProfile().name).toBe("Wanderer");
    expect(to.solo.localSnapshot()).toEqual({ pins: [], diary: [], photos: [] });
    expect(to.cards.getCards()).toEqual([]);
  });

  it("rejects invalid versions and corrupt JSON, record shapes, and room updates before writing", async () => {
    const from = await source();
    const bundle = await from.build({ scope: "all" });
    if (bundle.scope !== "all") throw new Error("Expected a whole travelogue");
    const to = await device();
    to.put("profile", { ...profile, name: "Destination" });
    const before = to.snapshot();
    const unsupported = JSON.stringify({ ...bundle, version: 2 });
    const badShape = JSON.stringify({ ...bundle, personal: { ...bundle.personal, solo: { ...bundle.personal.solo, pins: [{}] } } });
    const badRoom = JSON.stringify({ ...bundle, rooms: [{ ...bundle.rooms[0], update: "////" }] });
    expect(await to.restore(unsupported)).toEqual({ ok: false, reason: "unsupported-version" });
    for (const bad of ["{", badShape, badRoom]) expect(await to.restore(bad)).toEqual({ ok: false, reason: "corrupt" });
    expect(to.snapshot()).toEqual(before);
  });

  it("excludes node identity, drive keys, and AI settings even when extra fields exist in stored profile JSON", async () => {
    const from = await source();
    from.put("profile", { ...profile, nodeId: "device-specific-id", apiKey: "secret-in-profile" });
    from.put("nodeId", "device-specific-id");
    from.put("aiCompanion", { apiKey: "secret-in-ai" });
    const file = await from.serialize(await from.build({ scope: "all" }));
    for (const hidden of ["device-specific-id", "nodeId", "apiKey", "secret-in-profile", "secret-in-ai", "drive-secret", "encrypted-file"]) {
      expect(file).not.toContain(hidden);
    }
    expect(file).toContain(linkedDriveId);
  });

  it("authenticates encrypted files and reports missing and incorrect passphrases without writing", async () => {
    const from = await source();
    const file = await from.serialize(await from.build({ scope: "all" }), "remember this");
    expect(file).not.toContain(profile.id);
    expect(file).not.toContain("remember this");
    const to = await device();
    const before = to.snapshot();
    expect(await to.restore(file)).toEqual({ ok: false, reason: "passphrase-required" });
    expect(await to.restore(file, "different")).toEqual({ ok: false, reason: "wrong-passphrase" });
    expect(to.snapshot()).toEqual(before);
    expect((await to.restore(file, "remember this")).ok).toBe(true);
    expect(to.personal.getProfile().name).toBe(profile.name);
  });

  it("keeps unresolved photo metadata and its reference so restore can retry later", async () => {
    const from = await source();
    const file = await from.serialize(await from.build({ scope: "all" }));
    const to = await device();
    expect(await to.restore(file)).toMatchObject({ ok: true, summary: { missingPhotos: 1 } });
    expect(to.solo.localSnapshot().photos).toContainEqual(linkedPhoto);
    expect(to.images.has(linkedPhoto.id)).toBe(false);
    const reexport = await to.build({ scope: "all" });
    expect(reexport.scope === "all" && reexport.personal.solo.photos[1].image).toEqual({ ref: { fileId: linkedDriveId } });
    to.drive.set(linkedDriveId, jpg);
    expect(await to.restore(file)).toMatchObject({ ok: true, summary: { missingPhotos: 0 } });
    expect(to.images.get(linkedPhoto.id)).toEqual(jpg);
    expect(to.solo.localSnapshot().photos).toHaveLength(2);
  });
});
