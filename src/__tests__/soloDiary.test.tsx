// @vitest-environment happy-dom
// Regression: a solo journal entry used to appear as saved ~800ms before it was
// written, write failures never reached the UI, and an unreadable journal looked
// empty — so the next save replaced it. Everything here goes through the real
// screen, and the verdict is always the text found after reopening the app.
import { setImmediate as nextTurn } from "node:timers/promises";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addFakeFile, fakeOpfs } from "../lib/__tests__/fakeBlocks";

const KEY = "tc-travel:solo:diary";
const POINTER = `${KEY}:cid`;
const OLD = "Old text: the harbour at dawn.";
const NEW = "New text: the harbour at dawn, and the ferry we missed.";

// What survives closing the app: mistlib's key-value store, the blocks that
// earlier versions wrote, and localStorage.
const device = vi.hoisted(() => ({
  kv: new Map<string, Uint8Array>(),
  blocks: new Map<string, Uint8Array>(),
  values: new Map<string, string>(),
  fail: new Set<"engine" | "write" | "read" | "blockRead" | "pointerRead">(),
  holdWrite: false,
}));

vi.mock("../lib/mistNode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/mistNode")>()),
  ensureMistNode: async () => {
    if (device.fail.has("engine")) throw new Error("engine unavailable");
  },
}));
vi.mock("@tik-choco/mistlib-web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tik-choco/mistlib-web")>()),
  storage_kv_set: async (key: string, data: Uint8Array) => {
    if (device.holdWrite) await new Promise(() => {});
    if (device.fail.has("write")) throw new Error("OPFS write failed");
    device.kv.set(key, data);
  },
  storage_kv_get: async (key: string) => {
    if (device.fail.has("read")) throw new Error("OPFS read failed");
    return device.kv.get(key);
  },
}));

let root: HTMLDivElement | null = null;

// Drain the whole migration and archive read-back chain. The app's timeout
// clock stays frozen, so a delayed write cannot pass as an immediate save.
const settle = () => act(async () => { await nextTurn(); });

async function openApp() {
  vi.resetModules();
  const { DiaryScreen } = await import("../components/diary/DiaryScreen");
  root = document.createElement("div");
  document.body.append(root);
  await act(() => render(<DiaryScreen />, root!));
  await settle();
}

/** Closing kills pending timers, exactly like closing the tab. */
async function closeApp() {
  vi.clearAllTimers();
  if (!root) return;
  await act(() => render(null, root!));
  root.remove();
  root = null;
}

async function reopenHealthy(): Promise<string[]> {
  await closeApp();
  device.fail.clear();
  device.holdWrite = false;
  await openApp();
  return shownTexts();
}

const $ = <T extends Element = HTMLElement>(selector: string) => root!.querySelector<T>(selector);
const shownTexts = () => [...root!.querySelectorAll(".diary-card .list-item-sub")].map((el) => el.textContent ?? "");
const draft = () => $<HTMLTextAreaElement>(".diary-text-input")?.value;

async function click(selector: string) {
  expect($(selector), selector).not.toBeNull();
  await act(() => $(selector)!.click());
  await settle();
}

async function type(selector: string, value: string) {
  const field = $<HTMLInputElement>(selector)!;
  await act(() => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const pressSave = () => click(".diary-editor-actions .btn-primary");

async function writeNewEntry(text: string) {
  await click(".fab");
  await type("input.input", "Harbour");
  await type(".diary-text-input", text);
  await pressSave();
}

async function editEntryTo(text: string) {
  await click(".diary-card");
  await click('[aria-label="Edit"]');
  await type(".diary-text-input", text);
  await pressSave();
}

function expectUnsavedDraft(text: string) {
  expect(draft()).toBe(text);
  expect($(".diary-sheet [role=alert]")?.textContent).toContain("Not saved");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  device.kv.clear();
  device.blocks.clear();
  device.values.clear();
  device.fail.clear();
  device.holdWrite = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (key === POINTER && device.fail.has("pointerRead")) throw new Error("SecurityError");
      return device.values.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      device.values.set(key, value);
    },
    removeItem: (key: string) => void device.values.delete(key),
  });
  vi.stubGlobal("navigator", {
    language: "en",
    languages: ["en"],
    storage: fakeOpfs(device.blocks, () => {
      if (device.fail.has("blockRead")) throw new Error("OPFS read failed");
    }),
  });
  device.values.set("tc-travel:profile", JSON.stringify({ id: "test-traveller", name: "Test", color: "#b83", avatarEmoji: "🧭" }));
});

afterEach(async () => {
  await closeApp();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A device whose journal already holds OLD, as an earlier version stored it. */
function seedOldEntry() {
  const list = [{ id: "entry-1", by: "test-traveller", at: 1, title: "Harbour", text: OLD, mood: "merry", geo: null }];
  device.values.set(POINTER, addFakeFile(device.blocks, KEY, JSON.stringify(list)));
  return list;
}

describe("solo journal: closing right after saving", () => {
  it("keeps a new entry", async () => {
    await openApp();
    await writeNewEntry(NEW);
    expect(shownTexts()).toEqual([NEW]);
    expect(await reopenHealthy()).toEqual([NEW]);
  });

  it("keeps an edit", async () => {
    seedOldEntry();
    await openApp();
    await editEntryTo(NEW);
    expect(shownTexts()).toEqual([NEW]);
    expect(await reopenHealthy()).toEqual([NEW]);
  });

  it("does not present an edit as saved while it is still being written", async () => {
    seedOldEntry();
    await openApp();
    device.holdWrite = true;
    await editEntryTo(NEW);
    expect(draft()).toBe(NEW);
    expect(shownTexts()).toEqual([OLD]);
    expect(await reopenHealthy()).toEqual([OLD]);
  });
});

describe.each(["engine", "write"] as const)("solo journal: %s failure", (fault) => {
  it("keeps the draft and the stored text, and can be retried", async () => {
    seedOldEntry();
    await openApp();
    device.fail.add(fault);
    await editEntryTo(NEW);
    expectUnsavedDraft(NEW);
    expect(shownTexts()).toEqual([OLD]);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);

    expect(await reopenHealthy()).toEqual([OLD]);

    device.fail.add(fault);
    await editEntryTo(NEW);
    expectUnsavedDraft(NEW);
    device.fail.clear();
    await pressSave();
    expect(draft()).toBeUndefined();
    expect(await reopenHealthy()).toEqual([NEW]);
  });

  it("never lists a new entry that was not stored", async () => {
    await openApp();
    device.fail.add(fault);
    await writeNewEntry(NEW);
    expectUnsavedDraft(NEW);
    expect(shownTexts()).toEqual([]);
    device.fail.clear();
    await pressSave();
    expect(await reopenHealthy()).toEqual([NEW]); // once, not once per attempt
  });

  it("keeps an entry whose deletion was not stored", async () => {
    seedOldEntry();
    vi.stubGlobal("confirm", () => true);
    await openApp();
    device.fail.add(fault);
    await click(".diary-card");
    await click('[aria-label="Delete"]');
    expect($(".diary-sheet [role=alert]")?.textContent).toContain("Couldn't delete");
    expect(await reopenHealthy()).toEqual([OLD]);
  });
});

describe.each(["engine", "read", "blockRead", "pointerRead"] as const)("solo journal: temporary %s failure while loading", (fault) => {
  it("reports it instead of an empty journal, then recovers the text on retry", async () => {
    seedOldEntry();
    device.fail.add(fault);
    await openApp();
    expect($(".empty-state")).toBeNull();
    expect($(".diary-load-failed")).not.toBeNull();
    await click(".diary-load-failed button");
    expect($(".diary-load-failed")).not.toBeNull();
    device.fail.clear();
    await click(".diary-load-failed button");
    expect($(".diary-load-failed")).toBeNull();
    expect(shownTexts()).toEqual([OLD]);
  });

  it("does not let a new entry replace the unreadable journal", async () => {
    seedOldEntry();
    const pointer = device.values.get(POINTER);
    device.fail.add(fault);
    await openApp();
    await writeNewEntry(NEW);
    expectUnsavedDraft(NEW);
    expect(device.values.get(POINTER)).toBe(pointer);
    device.fail.clear();
    await pressSave();
    expect(await reopenHealthy()).toEqual([NEW, OLD]);
  });
});

describe("solo journal: entries from before the move to OPFS", () => {
  it("keeps the old copy until an edit is stored, then drops it", async () => {
    const list = seedOldEntry();
    device.values.delete(POINTER);
    device.values.set(KEY, JSON.stringify(list));
    device.fail.add("write");
    await openApp();
    expect(shownTexts()).toEqual([OLD]);
    await editEntryTo(NEW);
    expectUnsavedDraft(NEW);
    expect(JSON.parse(device.values.get(KEY)!)).toEqual(list);
    device.fail.clear();
    await pressSave();
    expect(device.values.has(KEY)).toBe(false);
    expect(await reopenHealthy()).toEqual([NEW]);
  });
});
