// The map tab's orchestrator: it picks the renderer and wires the globe's
// tap callbacks to the screens that live in OTHER modules.
//   - WebGL present  → the 3D area-accurate globe (GlobeMapLazy). Its photo and
//     country taps come back here as onOpenPhoto/onOpenCountry, and we mount the
//     album PhotoViewer and the sub-national drill-down (Japan's bespoke map, or
//     the generic SubnationalMap — worldwide, via admin1Resolver.ts) in response.
//   - No WebGL, or the globe fails to start → the original SVG WorldMap
//     (self-contained: its own FAB, stat card, and Japan drill-down), so low-end / no-GL devices still work.
// The globe deliberately imports neither the viewer nor the drill-down (they
// were built concurrently), so this thin layer is the single place they meet.
import { useCallback, useMemo, useRef, useState } from "preact/hooks";
import { Sparkles } from "lucide-preact";
import { useT } from "../../lib/i18n";
import type { AlbumPhoto, Member } from "../../lib/types";
import { useMembers } from "../../lib/store";
import { useProfile } from "../../lib/personal";
import { useAlbumPhotos, removeAlbumPhoto } from "../../lib/memories";
import { WorldMap } from "./WorldMap";
import { JapanMap } from "./JapanMap";
import { BragCard } from "./BragCard";
import { WorldBragCard } from "./WorldBragCard";
import { useVisitedCountries } from "./worldCollection";
import { PhotoViewer } from "../album/PhotoViewer";
import { supportsWebGL } from "./globe/supportsWebgl";
import { GlobeMapLazy } from "./globe/GlobeMapLazy";
import { SubnationalMap } from "./subnational/SubnationalMap";
import { subnationalEntry, SUBNATIONAL_COUNTRY_CODES } from "./subnational/registry";
import type { PickedLocation } from "./LocationPicker";
import "./map.i18n";
import "./map.css";

export function MapScreen() {
  const t = useT();
  // Probe once per mount. The probe can pass and the real renderer still fail
  // (context budget, blocked GPU), so the globe reports that back here too.
  const webglSupported = useMemo(() => supportsWebGL(), []);
  const [globeUnavailable, setGlobeUnavailable] = useState(false);
  const handleGlobeUnavailable = useCallback(() => setGlobeUnavailable(true), []);
  const albumPhotos = useAlbumPhotos();
  const members = useMembers();
  const [profile] = useProfile();
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [drillCountry, setDrillCountry] = useState<string | null>(null);
  const [bragOpen, setBragOpen] = useState(false);
  // GlobeMap owns its own stat card chrome (not ours to edit), so the world
  // brag trigger lives here instead as a standalone secondary button — same
  // gating (hidden until a country is actually visited) as WorldMap's chip.
  const visited = useVisitedCountries();
  const [worldBragOpen, setWorldBragOpen] = useState(false);
  // GlobeMap owns the encounter sheet privately; it writes its "open sheet at
  // this location" handler here every render (see GlobeMapProps.recordAtRef),
  // so the drill-downs we own here can reach it without either module
  // importing the other.
  const recordAtRef = useRef<((loc: PickedLocation) => void) | null>(null);

  // Fold the local profile in as a synthetic member so a SOLO photo (whose `by`
  // is the local profile id, absent from the room's member map) still reads as
  // "you" in the viewer — mirrors AlbumScreen's solo handling.
  const memberById = useMemo(() => {
    const map = new Map<string, Member>(members.map((m) => [m.id, m]));
    if (!map.has(profile.id)) {
      map.set(profile.id, {
        id: profile.id,
        name: profile.name,
        color: profile.color,
        avatarEmoji: profile.avatarEmoji,
        joinedAt: 0,
      });
    }
    return map;
  }, [members, profile.id, profile.name, profile.color, profile.avatarEmoji]);

  // All hooks are above this guard so hook order stays stable across renders
  // when a globe start failure flips this to the 2D map.
  if (!webglSupported || globeUnavailable) return <WorldMap />;

  const handleOpenPhoto = (photo: AlbumPhoto) => {
    const idx = albumPhotos.findIndex((p) => p.id === photo.id && p.source === photo.source);
    if (idx >= 0) setViewerIndex(idx);
  };

  const handleOpenCountry = (code: string) => {
    // Every country now drills down — jp gets JapanMap, everything else
    // SubnationalMap fed by admin1Resolver.ts's vendored/cache/network chain,
    // which degrades to its own "no data" state rather than needing a gate here.
    setDrillCountry(subnationalEntry(code).code);
  };

  const drillEntry = drillCountry ? subnationalEntry(drillCountry) : undefined;

  /** "Record an encounter here" from inside a drill-down: close the overlay
   *  and hand off to GlobeMap's own sheet, same as tapping the globe itself. */
  const handleRecordAt = (lat: number, lng: number, label: string, code: string) => {
    setDrillCountry(null);
    recordAtRef.current?.({ lat, lng, label, countryCode: code });
  };

  return (
    <>
      <GlobeMapLazy
        onOpenPhoto={handleOpenPhoto}
        onOpenCountry={handleOpenCountry}
        drillDownCodes={SUBNATIONAL_COUNTRY_CODES as string[]}
        recordAtRef={recordAtRef}
        onRenderUnavailable={handleGlobeUnavailable}
      />

      {/* World brag card trigger — opposite corner from GlobeMap's own "New
          Encounter" FAB, hidden until there's actually a country to brag about. */}
      {visited.size > 0 && (
        <button
          type="button"
          class="map-world-brag-fab"
          onClick={() => setWorldBragOpen(true)}
          aria-label={t("map.brag.makeWorld")}
        >
          <Sparkles size={22} />
        </button>
      )}

      {viewerIndex !== null && albumPhotos[viewerIndex] && (
        <PhotoViewer
          photos={albumPhotos}
          index={viewerIndex}
          memberById={memberById}
          ownId={profile.id}
          onClose={() => setViewerIndex(null)}
          onIndexChange={setViewerIndex}
          onDelete={(photo) => {
            removeAlbumPhoto(photo);
            setViewerIndex(null);
          }}
        />
      )}

      {/* Sub-national drill-down: Japan keeps its bespoke collection map (with a
          brag card); every other country uses the generic SubnationalMap,
          worldwide, via admin1Resolver.ts. */}
      {drillEntry?.kind === "japan" && (
        <JapanMap
          onClose={() => setDrillCountry(null)}
          onBrag={() => setBragOpen(true)}
          onRecordAt={(lat, lng, label) => handleRecordAt(lat, lng, label, "jp")}
        />
      )}
      {drillEntry?.kind === "generic" && drillCountry && (
        <SubnationalMap
          countryCode={drillCountry}
          onClose={() => setDrillCountry(null)}
          onRecordAt={(lat, lng, label) => handleRecordAt(lat, lng, label, drillCountry)}
        />
      )}
      {bragOpen && <BragCard onClose={() => setBragOpen(false)} />}
      {worldBragOpen && <WorldBragCard onClose={() => setWorldBragOpen(false)} />}
    </>
  );
}
