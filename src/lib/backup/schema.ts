import { isValidRoomId } from "../collab";
import { LANGUAGES } from "../types";
import type { Card, DiaryEntry, EncounterPin, GeoPoint, JoinedRoom, Member, Photo, Profile, ThemePref } from "../types";
import type { JourneyStore, StreakData } from "../personal";
import type { LocalPhoto } from "../local/localMemories";
import { photoDriveFileId } from "../drive/export";
import type { BackupImage, PersonalBackup } from "./bundle";

type Reader<T> = (value: unknown) => T;

export function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid travel backup data");
}

export function record(value: unknown): Record<string, unknown> {
  check(value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype);
  return value as Record<string, unknown>;
}

/** Validates and copies only declared fields. Room data uses exact shapes because its update is stored as bytes. */
export function fields<T>(value: unknown, readers: { [K in keyof T]-?: Reader<T[K]> }, exact = false): T {
  const source = record(value);
  if (exact) check(Object.keys(source).every((key) => Object.hasOwn(readers, key)));
  return Object.fromEntries(Object.entries<Reader<unknown>>(readers).map(([key, read]) => [key, read(source[key])])) as T;
}

export function list<T>(value: unknown, read: Reader<T>): T[] {
  check(Array.isArray(value));
  return value.map(read);
}

export function str(value: unknown): string {
  check(typeof value === "string");
  return value;
}

const id = (value: unknown): string => {
  const text = str(value);
  check(text.trim().length > 0);
  return text;
};

const number = (value: unknown): number => {
  check(typeof value === "number" && Number.isFinite(value));
  return value;
};

export function natural(value: unknown): number {
  const n = number(value);
  check(Number.isSafeInteger(n) && n >= 0);
  return n;
}

function bool(value: unknown): boolean {
  check(typeof value === "boolean");
  return value;
}

const optional = <T>(read: Reader<T>): Reader<T | undefined> => (value) => value === undefined ? undefined : read(value);

/** Canonical padded base64, matching drive/crypto.ts. Avoid decoding large photo strings during shape checks. */
export function base64(value: unknown): string {
  const text = str(value);
  check(text.length > 0 && text.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(text));
  const padding = text.indexOf("=");
  if (padding !== -1) {
    const tail = text.slice(padding);
    check(tail === "=" || tail === "==");
  }
  return text;
}

export function roomId(value: unknown): string {
  const text = str(value);
  check(isValidRoomId(text));
  return text;
}

export function joinedRoom(value: unknown): JoinedRoom {
  return fields<JoinedRoom>(value, { roomId, name: str, lastOpened: natural });
}

function geo(value: unknown): GeoPoint | null {
  return value === null ? null : fields<GeoPoint>(value, { lat: number, lng: number, countryCode: str }, true);
}

const authored = { id, by: id, at: natural };
const photoFields = { id, at: natural, caption: str, geo, width: natural, height: natural, arShot: bool };
const diaryFields = { ...authored, title: str, mood: str, geo };

export function pin(value: unknown): EncounterPin {
  return fields<EncounterPin>(value, {
    ...authored, lat: number, lng: number, countryCode: str, title: str, companions: (v) => list(v, str), note: str,
  }, true);
}

export function roomPhoto(value: unknown): Photo {
  return fields<Photo>(value, { ...photoFields, by: id, cid: id }, true);
}

export function diary(value: unknown): DiaryEntry {
  return fields<DiaryEntry>(value, { ...diaryFields, text: str }, true);
}

export function member(value: unknown): Member {
  return fields<Member>(value, {
    id, name: str, color: str, avatarEmoji: str, joinedAt: natural, avatarCid: optional(str), vrmCid: optional(str),
  }, true);
}

export function image(value: unknown, photoId: string): BackupImage {
  const attachment = record(value);
  check(Object.keys(attachment).length === 1);
  if (Object.hasOwn(attachment, "ref")) {
    const ref = record(attachment.ref);
    check(ref.fileId === photoDriveFileId(photoId));
    return { ref: { fileId: ref.fileId } };
  }
  if (attachment.missing === true) return { missing: true };
  return { base64: base64(attachment.base64) };
}

function readProfile(value: unknown): Profile {
  return fields<Profile>(value, {
    id, name: str, color: str, avatarEmoji: str,
    avatarImage: optional((v) => {
      const url = str(v);
      if (url === "") return url;
      const prefix = "data:image/jpeg;base64,";
      check(url.startsWith(prefix));
      base64(url.slice(prefix.length));
      return url;
    }),
    language: (v) => {
      const language = str(v) as Profile["language"];
      check(language === "auto" || LANGUAGES.includes(language));
      return language;
    },
    theme: optional((v) => {
      const theme = str(v) as ThemePref;
      check(theme === "light" || theme === "dark" || theme === "auto");
      return theme;
    }),
    showHomeVrm: optional(bool),
    cardMessage: optional(str),
  });
}

export function readPersonal(value: unknown): PersonalBackup {
  return fields<PersonalBackup>(value, {
    profile: readProfile,
    streak: (v) => fields<StreakData>(v, {
      lastActiveDay: (v) => {
        const day = str(v);
        if (day !== "") {
          check(/^\d{4}-\d{2}-\d{2}$/.test(day));
          check(new Date(day).toISOString().slice(0, 10) === day);
        }
        return day;
      },
      count: natural,
      longest: optional(natural),
    }),
    journey: (v) => fields<JourneyStore>(v, {
      pins: (v) => list(v, pin),
      photos: (v) => list(v, (p) => fields<JourneyStore["photos"][number]>(p, { ...photoFields, by: id })),
      diary: (v) => list(v, (d) => fields<JourneyStore["diary"][number]>(d, diaryFields)),
    }),
    cards: (v) => list(v, (v) => fields<Card>(v, {
      id, name: str, avatarEmoji: str, color: str, message: str, at: natural, receivedAt: optional(natural),
    })),
    onboardingDone: bool,
    solo: (v) => fields<PersonalBackup["solo"]>(v, {
      pins: (v) => list(v, pin),
      diary: (v) => list(v, diary),
      photos: (v) => list(v, (v) => {
        const photo = record(v);
        const meta = fields<LocalPhoto>(photo.meta, photoFields);
        return { meta, image: image(photo.image, meta.id) };
      }),
    }),
  });
}
