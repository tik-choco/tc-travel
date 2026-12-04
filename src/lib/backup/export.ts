import * as Y from "yjs";
import { getCards } from "../cards";
import { bytesToBase64 } from "../drive/crypto";
import { readLocalMemoriesForBackup } from "../local/localMemories";
import { isOnboardingDone } from "../onboarding";
import { getJoinedRooms, readPersonalForBackup } from "../personal";
import type { JoinedRoom } from "../types";
import { BACKUP_FORMAT, BACKUP_VERSION, type BackupBundle, type BackupImage, type BackupRequest, type RoomBackup } from "./bundle";
import { readRoomDoc, roomPhotos } from "./roomDoc";
import { joinedRoom, readPersonal } from "./schema";
import { backupStorage, type PhotoKey } from "./storage";

async function buildImage(photo: PhotoKey): Promise<BackupImage> {
  const fileId = await backupStorage.getDriveFileId(photo.id);
  if (fileId) return { ref: { fileId } };
  const bytes = await backupStorage.readImage(photo);
  return bytes?.byteLength ? { base64: bytesToBase64(bytes) } : { missing: true };
}

async function buildRoom(info: JoinedRoom): Promise<RoomBackup> {
  const room = joinedRoom(info);
  const saved = await backupStorage.readRoom(room.roomId);
  if (!saved) return { room, update: null, photos: [] };
  const doc = readRoomDoc(saved);
  try {
    const photos: RoomBackup["photos"] = [];
    for (const photo of roomPhotos(doc)) photos.push({ id: photo.id, image: await buildImage(photo) });
    return { room, update: bytesToBase64(Y.encodeStateAsUpdate(doc)), photos };
  } finally {
    doc.destroy();
  }
}

export async function buildBackupBundle(request: BackupRequest): Promise<BackupBundle> {
  const header = { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: new Date().toISOString() } as const;
  const joined = getJoinedRooms();
  if (request.scope === "room") {
    const room = joined.find((entry) => entry.roomId === request.roomId);
    if (!room) throw new Error("Unknown travel room");
    return { ...header, scope: "room", roomId: request.roomId, rooms: [await buildRoom(room)] };
  }

  const [personal, solo] = await Promise.all([readPersonalForBackup(), readLocalMemoriesForBackup()]);
  const photos = [];
  for (const meta of solo.photos) photos.push({ meta, image: await buildImage(meta) });
  const rooms = [];
  for (const room of joined) rooms.push(await buildRoom(room));
  return {
    ...header,
    scope: "all",
    rooms,
    personal: readPersonal({ ...personal, cards: getCards(), onboardingDone: isOnboardingDone(), solo: { ...solo, photos } }),
  };
}
