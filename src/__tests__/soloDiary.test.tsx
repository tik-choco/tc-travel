// @vitest-environment happy-dom
// Regression: a solo journal entry used to appear as saved ~800ms before it was
// written, write failures never reached the UI, and an unreadable journal looked
// empty — so the next save replaced it. Everything here goes through the real
// screen, and the verdict is always the text found after reopening the app.
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "tc-travel:solo:diary";
const POINTER = `${KEY}:cid`;
const OLD = "Old text: the harbour at dawn.";
const NEW = "New text: the harbour at dawn, and the ferry we missed.";

// What survives closing the app: content-addressed blocks and localStorage.
const device = vi.hoisted(() => ({
  blocks: new Map<string, Uint8Array>(),
  values: new Map<string, string>(),
  fail: new Set<"engine" | "bodyWrite" | "pointerWrite" | "bodyRead" | "pointerRead">(),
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
  storage_add: async (name: string, data: Uint8Array) => {
    if (device.holdWrite) await new Promise(() => {});
    if (device.fail.has("bodyWrite")) throw new Error("OPFS write failed");
    const cid = `${name}#${new TextDecoder().decode(data)}`;
    device.blocks.set(cid, data);
    return cid;
  },
  storage_get: async (cid: string) => {
    const data = device.blocks.get(cid);
    if (device.fail.has("bodyRead") || !data) throw new Error("OPFS read failed");
    return data;
  },
}));

let root: HTMLDivElement | null = null;

// Only microtasks: no timer fires, so nothing here can hide a delayed write.
const settle = () =>
  act(async () => {
    for (let i = 0; i < 100; i++) await Promise.resolve();
  });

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
      if (key === POINTER && device.fail.has("pointerWrite")) throw new Error("QuotaExceededError");
      device.values.set(key, value);
    },
    removeItem: (key: string) => void device.values.delete(key),
  });
  device.values.set("tc-travel:profile", JSON.stringify({ id: "test-traveller", name: "Test", color: "#b83", avatarEmoji: "🧭" }));
});

afterEach(async () => {
  await closeApp();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A device whose journal already holds OLD. */
function seedOldEntry() {
  const list = [{ id: "entry-1", by: "test-traveller", at: 1, title: "Harbour", text: OLD, mood: "merry", geo: null }];
  device.blocks.set("old-cid", new TextEncoder().encode(JSON.stringify(list)));
  device.values.set(POINTER, "old-cid");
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

describe.each(["engine", "bodyWrite", "pointerWrite"] as const)("solo journal: %s failure", (fault) => {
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

describe.each(["engine", "bodyRead", "pointerRead"] as const)("solo journal: temporary %s failure while loading", (fault) => {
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
    device.fail.add(fault);
    await openApp();
    await writeNewEntry(NEW);
    expectUnsavedDraft(NEW);
    expect(device.values.get(POINTER)).toBe("old-cid");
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
    device.fail.add("bodyWrite");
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
