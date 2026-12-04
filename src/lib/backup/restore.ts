import * as Y from "yjs";
import { restoreCards } from "../cards";
import { base64ToBytes } from "../drive/crypto";
import { readLocalMemoriesForBackup, restoreLocalMemories } from "../local/localMemories";
import { markOnboardingDone } from "../onboarding";
import { restoreJoinedRooms, restoreJourney, restoreProfile, restoreStreak } from "../personal";
import { BACKUP_FORMAT, BACKUP_VERSION, type BackupBundle, type BackupImage, type RoomBackup } from "./bundle";
import { openBackupFile, type BackupFailure } from "./file";
import { mergeRoomUpdate, readRoomDoc, roomJourney, roomPhotos } from "./roomDoc";
import { base64, check, image, joinedRoom, list, natural, readPersonal, record, roomId, str } from "./schema";
import { backupStorage, type PhotoKey } from "./storage";

export interface RestoreSummary {
  rooms: number;
  pins: number;
  diary: number;
  cards: number;
  photos: number;
  missingPhotos: number;
}

export type RestoreResult = BackupFailure | { ok: false; reason: "storage-error" } | { ok: true; summary: RestoreSummary };

function readRoom(value: unknown): RoomBackup {
  const entry = record(value);
  const room = joinedRoom(entry.room);
  const update = entry.update === null ? null : base64(entry.update);
  const doc = readRoomDoc(update === null ? null : base64ToBytes(update));
  try {
    const remaining = new Set(roomPhotos(doc).map((photo) => photo.id));
    const photos = list(entry.photos, (value) => {
      const photo = record(value);
      const id = str(photo.id);
      check(remaining.delete(id));
      return { id, image: image(photo.image, id) };
    });
    check(remaining.size === 0);
    return { room, update, photos };
  } finally {
    doc.destroy();
  }
}

export async function parseBackup(text: string, passphrase = ""): Promise<BackupFailure | { ok: true; bundle: BackupBundle }> {
  const opened = await openBackupFile(text, passphrase);
  if (opened.ok === false) return opened;
  try {
    const value = record(opened.value);
    check(value.format === BACKUP_FORMAT);
    if (natural(value.version) !== BACKUP_VERSION) return { ok: false, reason: "unsupported-version" };
    const createdAt = str(value.createdAt);
    check(new Date(createdAt).toISOString() === createdAt);
    const header = { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt } as const;
    const rooms = list(value.rooms, readRoom);
    if (value.scope === "all") {
      check(!Object.hasOwn(value, "roomId") && new Set(rooms.map(({ room }) => room.roomId)).size === rooms.length);
      return { ok: true, bundle: { ...header, scope: "all", rooms, personal: readPersonal(value.personal) } };
    }
    check(value.scope === "room" && !Object.hasOwn(value, "personal") && rooms.length === 1);
    const id = roomId(value.roomId);
    check(rooms[0].room.roomId === id);
    return { ok: true, bundle: { ...header, scope: "room", roomId: id, rooms: [rooms[0]] } };
  } catch {
    return { ok: false, reason: "corrupt" };
  }
}

async function mergeBundle(bundle: BackupBundle): Promise<RestoreSummary> {
  const summary: RestoreSummary = { rooms: bundle.rooms.length, pins: 0, diary: 0, cards: 0, photos: 0, missingPhotos: 0 };
  let drive: ReturnType<typeof backupStorage.driveReader> | undefined;

  async function restoreImage(photo: PhotoKey, attachment: BackupImage): Promise<void> {
    summary.photos++;
    if ("ref" in attachment) await backupStorage.rememberDriveFile(photo.id, attachment.ref.fileId);
    if (await backupStorage.readCachedImage(photo)) return;
    let bytes: Uint8Array | null = null;
    if ("base64" in attachment) bytes = base64ToBytes(attachment.base64);
    if ("ref" in attachment) {
      drive ??= backupStorage.driveReader();
      bytes = await (await drive)(attachment.ref.fileId);
    }
    if (bytes?.byteLength) await backupStorage.writeImage(photo, bytes);
    else if (!photo.cid || !(await backupStorage.readImage(photo))?.byteLength) summary.missingPhotos++;
  }

  if (bundle.scope === "all") {
    const { profile, streak, journey, cards, onboardingDone, solo } = bundle.personal;
    const existing = await readLocalMemoriesForBackup();
    restoreProfile(profile, Boolean(existing.pins.length || existing.diary.length || existing.photos.length));
    restoreStreak(streak);
    if (onboardingDone) markOnboardingDone(true);
    restoreCards(cards);
    await restoreJourney(journey);
    for (const { meta, image } of solo.photos) await restoreImage(meta, image);
    await restoreLocalMemories({ pins: solo.pins, diary: solo.diary, photos: solo.photos.map(({ meta }) => meta) });
    summary.pins += solo.pins.length;
    summary.diary += solo.diary.length;
    summary.cards += cards.length;
  }

  for (const { room, update, photos } of bundle.rooms) {
    if (!update) continue;
    const bytes = base64ToBytes(update);
    const source = readRoomDoc(bytes);
    try {
      const photosById = new Map(roomPhotos(source).map((photo) => [photo.id, photo]));
      for (const photo of photos) await restoreImage(photosById.get(photo.id)!, photo.image);
      const merged = await backupStorage.mergeRoom(room.roomId, (saved) => {
        const target = readRoomDoc(saved);
        try {
          mergeRoomUpdate(target, source, bytes);
          return Y.encodeStateAsUpdate(target);
        } finally {
          target.destroy();
        }
      });
      const restored = readRoomDoc(merged);
      try {
        await restoreJourney(roomJourney(restored));
      } finally {
        restored.destroy();
      }
      summary.pins += source.getArray("pins").length;
      summary.diary += source.getArray("diary").length;
    } finally {
      source.destroy();
    }
  }
  restoreJoinedRooms(bundle.rooms.map(({ room }) => room));
  return summary;
}

// Imports on the same page run in order. Each storage adapter merges against
// current state, so retrying after a quota/storage failure is safe.
let restoreChain: Promise<unknown> = Promise.resolve();

export async function restoreBackup(text: string, passphrase = ""): Promise<RestoreResult> {
  const parsed = await parseBackup(text, passphrase);
  if (parsed.ok === false) return parsed;
  const result = restoreChain.then(() => mergeBundle(parsed.bundle));
  restoreChain = result.catch(() => {});
  try {
    return { ok: true, summary: await result };
  } catch {
    return { ok: false, reason: "storage-error" };
  }
}
