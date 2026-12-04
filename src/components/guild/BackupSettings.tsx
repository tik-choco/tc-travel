import "./backup.i18n";
import { useRef, useState } from "preact/hooks";
import { Download, Upload } from "lucide-preact";
import { useT, getLanguage, setLanguage } from "../../lib/i18n";
import { getProfile, useJoinedRooms } from "../../lib/personal";
import { applyTheme } from "../../lib/theme";
import { buildBackupBundle } from "../../lib/backup/export";
import { downloadBackup, serializeBackup } from "../../lib/backup/file";
import { restoreBackup, type RestoreSummary } from "../../lib/backup/restore";

type Status = { key: string } | { summary: RestoreSummary };

export function BackupSettings() {
  const t = useT();
  const rooms = useJoinedRooms();
  const fileRef = useRef<HTMLInputElement>(null);
  const [roomId, setRoomId] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);

  const exportFile = async () => {
    setBusy(true);
    setStatus({ key: "backup.exporting" });
    try {
      const bundle = await buildBackupBundle(roomId ? { scope: "room", roomId } : { scope: "all" });
      downloadBackup(bundle, await serializeBackup(bundle, passphrase));
      setStatus({ key: "backup.downloaded" });
    } catch {
      setStatus({ key: "backup.exportFailed" });
    } finally {
      setBusy(false);
    }
  };

  const restoreFile = async (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    input.value = "";
    setBusy(true);
    setStatus({ key: "backup.restoring" });
    try {
      const result = await restoreBackup(await file.text(), passphrase);
      if (result.ok === false) {
        setStatus({ key: `backup.error.${result.reason}` });
        return;
      }
      const profile = getProfile();
      if (profile.language !== "auto" && profile.language !== getLanguage()) setLanguage(profile.language);
      applyTheme(profile.theme ?? "light");
      setStatus({ summary: result.summary });
    } catch {
      setStatus({ key: "backup.readFailed" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="settings-row">
      <h2 class="title-ornate guild-section-title">{t("backup.title")}</h2>
      <div class="field">
        <label for="backup-scope">{t("backup.scope")}</label>
        <select id="backup-scope" class="input" value={roomId} disabled={busy} onChange={(e) => setRoomId(e.currentTarget.value)}>
          <option value="">{t("backup.all")}</option>
          {rooms.map((room) => <option key={room.roomId} value={room.roomId}>{room.name || room.roomId}</option>)}
        </select>
      </div>
      <div class="field">
        <label for="backup-passphrase">{t("backup.passphrase")}</label>
        <input id="backup-passphrase" class="input" type="password" autoComplete="off" disabled={busy}
          value={passphrase} onInput={(e) => setPassphrase(e.currentTarget.value)} />
      </div>
      <div class="settings-avatar-image-actions">
        <button type="button" class="btn btn-outlined" disabled={busy} onClick={exportFile}>
          <Download size={16} aria-hidden="true" /> {t("backup.export")}
        </button>
        <button type="button" class="btn btn-outlined" disabled={busy} onClick={() => fileRef.current?.click()}>
          <Upload size={16} aria-hidden="true" /> {t("backup.restore")}
        </button>
      </div>
      <input ref={fileRef} type="file" accept=".json,application/json" hidden disabled={busy} onChange={restoreFile} />
      <div role="status">
        {status && ("key" in status ? t(status.key) : (
          <>
            <p>{t("backup.restored", { ...status.summary })}</p>
            {status.summary.missingPhotos > 0 && <p>{t("backup.missingPhotos", { count: status.summary.missingPhotos })}</p>}
          </>
        ))}
      </div>
    </div>
  );
}
