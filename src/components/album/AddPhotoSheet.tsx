import { useEffect, useRef, useState } from "preact/hooks";
import { Camera, ImagePlus, LoaderCircle, MapPin, MapPinPlus, Trash2, X } from "lucide-preact";
import { addPhotoAuto } from "../../lib/memories";
import { compressImage } from "../../lib/photo";
import { countryName, lookupCountry } from "../../lib/geo";
import { useSession } from "../../lib/store";
import { getLanguage, useT } from "../../lib/i18n";
import type { GeoPoint } from "../../lib/types";
import {
  DEFAULT_ATTACH_LOCATION,
  createPhotoLocator,
  defaultIncludeLocation,
  getBrowserPosition,
  resolvePhotoGeo,
  type PhotoSource,
} from "./photoLocation";

type PendingStatus = "compressing" | "ready" | "saving" | "done" | "error";
type HereState = "idle" | "locating" | "ready" | "failed";

interface PendingPhoto {
  key: string;
  file: File;
  previewUrl: string;
  status: PendingStatus;
  caption: string;
  bytes: Uint8Array | null;
  width: number;
  height: number;
  /** Whether this photo keeps the location when "Add location" is on. Camera
   * shots start with it; photos picked from the device start without it. */
  includeGeo: boolean;
}

interface AddPhotoSheetProps {
  onClose: () => void;
}

export function AddPhotoSheet({ onClose }: AddPhotoSheetProps) {
  const t = useT();
  const session = useSession();
  const [pending, setPending] = useState<PendingPhoto[]>([]);
  // Location is opt-in: nothing is requested until the user turns this on.
  const [attachLocation, setAttachLocation] = useState(DEFAULT_ATTACH_LOCATION);
  const [here, setHere] = useState<GeoPoint | null>(null);
  const [hereState, setHereState] = useState<HereState>("idle");
  const locatorRef = useRef(createPhotoLocator({ getPosition: getBrowserPosition, lookupCountry }));
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);

  // Blob preview URLs must outlive individual renders but not the sheet:
  // revoke whatever is still pending when the sheet unmounts (save-all,
  // cancel, or tab switch), not only on per-item removal.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => {
    return () => {
      for (const item of pendingRef.current) URL.revokeObjectURL(item.previewUrl);
    };
  }, []);

  const patch = (key: string, changes: Partial<PendingPhoto>) => {
    setPending((list) => list.map((p) => (p.key === key ? { ...p, ...changes } : p)));
  };

  const processOne = async (item: PendingPhoto) => {
    try {
      const { bytes, width, height } = await compressImage(item.file);
      patch(item.key, { status: "ready", bytes, width, height });
    } catch {
      patch(item.key, { status: "error" });
    }
  };

  const locateHere = () => {
    setHereState("locating");
    void locatorRef.current.locate().then((geo) => {
      setHere(geo);
      setHereState(geo ? "ready" : "failed");
    });
  };

  const toggleAttachLocation = (on: boolean) => {
    setAttachLocation(on);
    if (on && (hereState === "idle" || hereState === "failed")) locateHere();
  };

  const handleFiles = (files: FileList | null, source: PhotoSource) => {
    if (!files || files.length === 0) return;
    const items: PendingPhoto[] = Array.from(files).map((file) => ({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      status: "compressing",
      caption: "",
      bytes: null,
      width: 0,
      height: 0,
      includeGeo: defaultIncludeLocation(source),
    }));
    setPending((list) => [...list, ...items]);
    for (const item of items) void processOne(item);
  };

  const removePending = (key: string) => {
    setPending((list) => {
      const item = list.find((p) => p.key === key);
      if (item) URL.revokeObjectURL(item.previewUrl);
      return list.filter((p) => p.key !== key);
    });
  };

  const hasReady = pending.some((p) => p.status === "ready");
  const isSaving = pending.some((p) => p.status === "saving");

  const handleSaveAll = async () => {
    const ready = pending.filter((p) => p.status === "ready" && p.bytes);
    for (const item of ready) {
      patch(item.key, { status: "saving" });
      try {
        // A failed lookup was already shown as "saving without location", so
        // don't silently retry it here.
        const attach = attachLocation && hereState !== "failed";
        const geo = await resolvePhotoGeo(attach, item.includeGeo, locatorRef.current);
        // Routes to the room Y.Doc when in a party, else the local solo store —
        // capture works with or without peers.
        await addPhotoAuto(item.bytes as Uint8Array, {
          caption: item.caption.trim(),
          geo,
          width: item.width,
          height: item.height,
          arShot: false,
        });
        patch(item.key, { status: "done" });
      } catch {
        patch(item.key, { status: "error" });
      }
    }
    onClose();
  };

  const statusLabel = (status: PendingStatus) => {
    switch (status) {
      case "compressing":
        return t("album.status.compressing");
      case "ready":
        return t("album.status.ready");
      case "saving":
        return t("album.status.saving");
      case "done":
        return t("album.status.ready");
      case "error":
        return t("album.status.error");
    }
  };

  const placeLabel = (geo: GeoPoint) =>
    geo.countryCode ? countryName(geo.countryCode, getLanguage()) : t("album.locationUnnamed");

  const renderLocation = (item: PendingPhoto) => {
    const locked = item.status === "saving" || item.status === "done";
    if (!item.includeGeo) {
      return (
        <span class="pending-location-row">
          <span>{t("album.noLocation")}</span>
          {!locked && (
            <button type="button" class="pending-location-btn" onClick={() => patch(item.key, { includeGeo: true })}>
              <MapPinPlus size={14} /> {t("album.addLocation")}
            </button>
          )}
        </span>
      );
    }
    if (hereState === "locating" || !here) {
      return (
        <span class="pending-location-row">
          <LoaderCircle class="spin" size={14} /> {t("album.status.locating")}
        </span>
      );
    }
    return (
      <span class="pending-location-row">
        <MapPin size={14} />
        <span>{placeLabel(here)}</span>
        {!locked && (
          <button type="button" class="pending-location-btn" onClick={() => patch(item.key, { includeGeo: false })}>
            <X size={14} /> {t("album.removeLocation")}
          </button>
        )}
      </span>
    );
  };

  return (
    <div class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal-card sheet">
        <div class="sheet-handle" />
        <div class="sheet-title-row">
          <h2 class="sheet-title title-ornate">{t("album.pickerTitle")}</h2>
          <span class="sheet-scope-badge">{session ? t("album.scopeParty") : t("album.scopePrivate")}</span>
        </div>

        <div class="sheet-choice-row">
          <button
            type="button"
            class="btn btn-tonal sheet-choice-btn"
            onClick={() => cameraInputRef.current?.click()}
          >
            <Camera size={18} /> {t("album.pickCamera")}
          </button>
          <button
            type="button"
            class="btn btn-tonal sheet-choice-btn"
            onClick={() => filesInputRef.current?.click()}
          >
            <ImagePlus size={18} /> {t("album.pickFiles")}
          </button>
        </div>

        <div class="sheet-location-toggle">
          <label class="sheet-location-label">
            <input
              type="checkbox"
              checked={attachLocation}
              disabled={isSaving}
              onChange={(e) => toggleAttachLocation((e.target as HTMLInputElement).checked)}
            />
            {t("album.attachLocation")}
          </label>
          <p class="sheet-location-hint">
            {session ? t("album.attachLocationHintParty") : t("album.attachLocationHint")}
          </p>
          {attachLocation && hereState === "failed" && (
            <p class="sheet-location-hint sheet-location-failed">{t("album.locationFailed")}</p>
          )}
        </div>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          class="visually-hidden"
          onChange={(e) => {
            handleFiles(e.currentTarget.files, "camera");
            e.currentTarget.value = "";
          }}
        />
        <input
          ref={filesInputRef}
          type="file"
          accept="image/*"
          multiple
          class="visually-hidden"
          onChange={(e) => {
            handleFiles(e.currentTarget.files, "files");
            e.currentTarget.value = "";
          }}
        />

        {pending.length > 0 && (
          <ul class="pending-list">
            {pending.map((item) => (
              <li key={item.key} class="pending-item">
                <img src={item.previewUrl} alt="" class="pending-thumb" />
                <div class="pending-body">
                  <input
                    type="text"
                    class="input pending-caption-input"
                    placeholder={t("album.captionPlaceholder")}
                    value={item.caption}
                    disabled={item.status === "saving" || item.status === "done"}
                    onInput={(e) => patch(item.key, { caption: (e.target as HTMLInputElement).value })}
                  />
                  <span class="pending-status-row">
                    {(item.status === "compressing" || item.status === "saving") && (
                      <LoaderCircle class="spin" size={14} />
                    )}
                    {statusLabel(item.status)}
                  </span>
                  {attachLocation && hereState !== "failed" && renderLocation(item)}
                </div>
                {item.status !== "saving" && item.status !== "done" && (
                  <button
                    type="button"
                    class="pending-remove"
                    onClick={() => removePending(item.key)}
                    aria-label={t("album.removePending")}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        <div class="sheet-actions">
          <button type="button" class="btn" onClick={onClose} disabled={isSaving}>
            <X size={16} /> {t("album.cancel")}
          </button>
          <button type="button" class="btn btn-primary" onClick={handleSaveAll} disabled={!hasReady || isSaving}>
            {isSaving && <LoaderCircle class="spin" size={16} />} {t("album.saveAll")}
          </button>
        </div>
      </div>
    </div>
  );
}
