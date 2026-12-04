import type { Card, DiaryEntry, EncounterPin, JoinedRoom, Profile } from "../types";
import type { JourneyStore, StreakData } from "../personal";
import type { LocalPhoto } from "../local/localMemories";

export const BACKUP_FORMAT = "tc-travel-backup";
export const BACKUP_VERSION = 1;

export type BackupRequest = { scope: "all"; roomId?: never } | { scope: "room"; roomId: string };

/** A drive-index file ID carries neither a folder key nor device stamps. */
export type BackupImage = { ref: { fileId: string } } | { base64: string } | { missing: true };

export interface RoomBackup {
  room: JoinedRoom;
  update: string | null;
  photos: { id: string; image: BackupImage }[];
}

export interface PersonalBackup {
  profile: Profile;
  streak: StreakData;
  journey: JourneyStore;
  cards: Card[];
  onboardingDone: boolean;
  solo: { pins: EncounterPin[]; diary: DiaryEntry[]; photos: { meta: LocalPhoto; image: BackupImage }[] };
}

interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  createdAt: string;
}

export type BackupBundle = BackupHeader & (
  | { scope: "all"; personal: PersonalBackup; rooms: RoomBackup[] }
  | { scope: "room"; roomId: string; rooms: [RoomBackup] }
);
