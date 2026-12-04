import * as Y from "yjs";
import { readDocStateForBackup, updateDocState } from "../docPersist";
import { getActiveRoomDoc, getRoomPhotoBytes } from "../store";
import { getLocalPhotoBytes, getRememberedDriveFileId, getRestoredRoomPhotoBytes, saveBackupPhotoValue } from "../local/localMemories";
import { getExportedPhotoFileId } from "../drive/export";
import { listDriveFiles, loadDriveFileBytes } from "../drive/reader";
import { mergeRoomUpdate, readRoomDoc } from "./roomDoc";

export interface PhotoKey {
  id: string;
  cid?: string;
}

function photoKey(photo: PhotoKey): IDBValidKey {
  return photo.cid ? ["room", photo.cid] : photo.id;
}

/** The browser-only storage and drive operations can be replaced in node tests. */
const browserStorage = {
  async readRoom(roomId: string): Promise<Uint8Array | null> {
    const saved = await readDocStateForBackup(roomId);
    const live = getActiveRoomDoc(roomId);
    if (!live) return saved;
    const update = Y.encodeStateAsUpdate(live);
    return saved ? Y.mergeUpdates([saved, update]) : update;
  },
  async mergeRoom(roomId: string, merge: (saved: Uint8Array | null) => Uint8Array): Promise<Uint8Array> {
    const merged = await updateDocState(roomId, (saved) => {
      const live = getActiveRoomDoc(roomId);
      const update = live ? Y.encodeStateAsUpdate(live) : null;
      return merge(saved && update ? Y.mergeUpdates([saved, update]) : saved ?? update);
    });
    const live = getActiveRoomDoc(roomId);
    if (live) {
      const snapshot = readRoomDoc(merged);
      try {
        mergeRoomUpdate(live, snapshot, merged);
      } finally {
        snapshot.destroy();
      }
    }
    return merged;
  },
  async readImage(photo: PhotoKey): Promise<Uint8Array | null> {
    return photo.cid ? getRoomPhotoBytes(photo.cid).catch(() => null) : getLocalPhotoBytes(photo.id);
  },
  async readCachedImage(photo: PhotoKey): Promise<Uint8Array | null> {
    return photo.cid ? getRestoredRoomPhotoBytes(photo.cid) : getLocalPhotoBytes(photo.id);
  },
  async getDriveFileId(id: string): Promise<string | null> {
    return getExportedPhotoFileId(id) ?? await getRememberedDriveFileId(id);
  },
  async writeImage(photo: PhotoKey, bytes: Uint8Array): Promise<void> {
    await saveBackupPhotoValue(photoKey(photo), bytes);
  },
  async rememberDriveFile(id: string, fileId: string): Promise<void> {
    await saveBackupPhotoValue(["drive", id], fileId);
  },
  async driveReader(): Promise<(fileId: string) => Promise<Uint8Array | null>> {
    const entries = await listDriveFiles();
    const files = new Map(entries.filter((entry) => entry.mimeType === "image/jpeg").map((entry) => [entry.id, entry]));
    return async (id) => {
      const file = files.get(id);
      return file ? loadDriveFileBytes(file).catch(() => null) : null;
    };
  },
};

export let backupStorage = browserStorage;

export function __setBackupStorageForTest(storage: Partial<typeof browserStorage> | null): void {
  backupStorage = { ...browserStorage, ...storage };
}
