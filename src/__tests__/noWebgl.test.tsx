// @vitest-environment happy-dom
// Regression: without WebGL the Home companion's renderer threw inside an
// effect, so the app-wide ErrorBoundary replaced everything — tab bar included —
// right after Home had painted, on every load. 3D is decoration: Home and the
// journal must stay reachable. Renders the real App with the real three.js.
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The P2P engine (wasm) is irrelevant here and must not start in a unit test.
vi.mock("../lib/mistNode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/mistNode")>()),
  ensureMistNode: () => Promise.reject(new Error("mist disabled in test")),
}));
vi.mock("../components/guild/AiRuntime", () => ({ AiRuntime: () => null }));
vi.mock("../lib/drive/autoExport", () => ({ scheduleDriveAutoExport: () => {} }));

import { App } from "../app";

type GetContext = (type: string, attributes?: unknown) => unknown;

let root: HTMLDivElement;

function stubGetContext(impl: GetContext) {
  return vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(impl as unknown as HTMLCanvasElement["getContext"]);
}

async function mountApp() {
  await act(() => render(<App />, root));
}

const crashed = () => root.querySelector(".error-boundary-screen") !== null;

async function expectJournalReachable() {
  expect(crashed()).toBe(false);
  expect(root.querySelector(".home-hero-avatar")).not.toBeNull();
  const journalTab = [...root.querySelectorAll<HTMLButtonElement>(".tab-bar-btn")].find(
    (button) => button.textContent?.trim() === "Journal",
  );
  expect(journalTab).toBeDefined();
  await act(() => journalTab!.click());
  expect(crashed()).toBe(false);
  expect(root.querySelector(".diary-screen")).not.toBeNull();
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(async () => {
  await act(() => render(null, root));
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("App without a usable WebGL context", () => {
  it("opens Home and the journal when WebGL is unavailable", async () => {
    stubGetContext(() => null);
    await mountApp();
    expect(root.querySelector(".home-vrm-stage")).toBeNull();
    await expectJournalReachable();
  });

  it("opens Home and the journal when the probe passes but the renderer cannot start", async () => {
    vi.stubGlobal("WebGL2RenderingContext", class {});
    // The probe asks without attributes; three.js always passes them.
    const getContext = stubGetContext((type, attributes) =>
      type === "webgl2" && attributes === undefined ? { getExtension: () => null } : null,
    );
    await mountApp();
    expect(root.querySelector(".home-vrm-stage")).not.toBeNull();
    // The stage chunk loads lazily; wait for it to give up or take the app down.
    await vi.waitFor(() => expect(root.querySelector(".home-vrm-stage")).toBeNull(), { timeout: 15_000 });
    expect(getContext).toHaveBeenCalledWith("webgl2", expect.anything());
    await expectJournalReachable();
  }, 20_000);
});
