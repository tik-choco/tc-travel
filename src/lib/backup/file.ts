import { decryptJson, encryptJson, type EncryptedPayload } from "../drive/crypto";
import { BACKUP_FORMAT, BACKUP_VERSION, type BackupBundle } from "./bundle";
import { base64, check, natural, record, str } from "./schema";

export type BackupRejection = "unsupported-version" | "corrupt" | "passphrase-required" | "wrong-passphrase" | "crypto-unavailable";
export type BackupFailure = { ok: false; reason: BackupRejection };

export async function serializeBackup(bundle: BackupBundle, passphrase = ""): Promise<string> {
  if (!passphrase.trim()) return JSON.stringify(bundle);
  const encrypted = await encryptJson(bundle, passphrase);
  return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, encrypted });
}

function readEnvelope(value: unknown): EncryptedPayload {
  const v = record(value);
  const salt = base64(v.salt);
  const iv = base64(v.iv);
  const cipherText = base64(v.cipherText);
  check(v.version === 1 && v.algorithm === "AES-GCM" && v.kdf === "PBKDF2-SHA256");
  const iterations = natural(v.iterations);
  check(iterations >= 100_000 && iterations <= 1_000_000);
  check(salt.length === 24 && salt.endsWith("==") && iv.length === 16 && !iv.includes("="));
  check(cipherText.length >= 24);
  return { version: 1, algorithm: "AES-GCM", kdf: "PBKDF2-SHA256", iterations, salt, iv, cipherText };
}

export async function openBackupFile(text: string, passphrase: string): Promise<BackupFailure | { ok: true; value: unknown }> {
  try {
    const outer = record(JSON.parse(text));
    check(str(outer.format) === BACKUP_FORMAT);
    if (natural(outer.version) !== BACKUP_VERSION) return { ok: false, reason: "unsupported-version" };
    if (!Object.hasOwn(outer, "encrypted")) return { ok: true, value: outer };
    const encrypted = readEnvelope(outer.encrypted);
    if (!passphrase.trim()) return { ok: false, reason: "passphrase-required" };
    if (!globalThis.crypto?.subtle) return { ok: false, reason: "crypto-unavailable" };
    try {
      return { ok: true, value: await decryptJson<unknown>(encrypted, passphrase) };
    } catch (error) {
      // AES-GCM authentication cannot distinguish a wrong passphrase from modified ciphertext.
      if (error instanceof Error && error.name === "OperationError") return { ok: false, reason: "wrong-passphrase" };
      throw error;
    }
  } catch {
    return { ok: false, reason: "corrupt" };
  }
}

export function downloadBackup(bundle: BackupBundle, contents: string): void {
  const scope = bundle.scope === "room" ? bundle.roomId : "all";
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `tc-travel-${scope}-${bundle.createdAt.slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
