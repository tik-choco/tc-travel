import { registerTranslations } from "../../lib/i18n";

registerTranslations({
  "backup.title": { en: "Travelogue Backup", ja: "旅のバックアップ" },
  "backup.scope": { en: "What to export", ja: "書き出す範囲" },
  "backup.all": { en: "Whole travelogue", ja: "旅の記録すべて" },
  "backup.passphrase": { en: "Passphrase (optional)", ja: "パスフレーズ（任意）" },
  "backup.export": { en: "Export", ja: "書き出し" },
  "backup.restore": { en: "Restore", ja: "復元" },
  "backup.exporting": { en: "Preparing backup…", ja: "バックアップを作成しています…" },
  "backup.restoring": { en: "Restoring backup…", ja: "バックアップを復元しています…" },
  "backup.downloaded": { en: "Backup download started.", ja: "バックアップのダウンロードを開始しました。" },
  "backup.exportFailed": { en: "Could not export the backup.", ja: "バックアップを書き出せませんでした。" },
  "backup.readFailed": { en: "Could not read the backup file.", ja: "バックアップファイルを読み込めませんでした。" },
  "backup.error.unsupported-version": { en: "This backup version is unsupported.", ja: "このバックアップのバージョンには対応していません。" },
  "backup.error.corrupt": { en: "The file is damaged or is an invalid TC Travel backup.", ja: "ファイルが壊れているか、TC Travel のバックアップ形式と異なります。" },
  "backup.error.passphrase-required": { en: "Enter the backup passphrase and select the file again.", ja: "バックアップのパスフレーズを入力し、ファイルを選び直してください。" },
  "backup.error.wrong-passphrase": { en: "The passphrase is incorrect or the encrypted file is damaged.", ja: "パスフレーズが違うか、暗号化ファイルが壊れています。" },
  "backup.error.crypto-unavailable": { en: "Open TC Travel over HTTPS to restore this encrypted backup.", ja: "暗号化したバックアップを復元するには、HTTPS で TC Travel を開いてください。" },
  "backup.error.storage-error": { en: "Storage stopped the restore. Some items may have been saved. You can select the same file to retry.", ja: "保存先でエラーが発生し、復元を中断しました。一部の記録は保存済みの場合があります。同じファイルを選ぶと再試行できます。" },
  "backup.restored": {
    en: (p) => `Backup processed · Trips ${p.rooms} · Pins ${p.pins} · Diary ${p.diary} · Cards ${p.cards} · Photos ${p.photos}`,
    ja: (p) => `復元が完了しました（旅 ${p.rooms}件・ピン ${p.pins}件・日記 ${p.diary}件・カード ${p.cards}件・写真 ${p.photos}件）。`,
  },
  "backup.missingPhotos": {
    en: (p) => `Images unavailable for ${p.count} photos. Their details were kept.`,
    ja: (p) => `写真 ${p.count}件の画像を取得できませんでした。撮影日時などの詳細は保存しました。`,
  },
});
