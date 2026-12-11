// Node-only runner (no DOM): exercise the boundary's contract directly. The
// scoped form (fallback + onError) is what keeps an optional widget — the Home
// 3D companion — from blanking the whole app when WebGL is unavailable.
import { describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../ErrorBoundary";
import { supportsWebGL } from "../../map/globe/supportsWebgl";

describe("ErrorBoundary", () => {
  it("renders the scoped fallback and notifies onError instead of the crash panel", () => {
    const onError = vi.fn();
    const boundary = new ErrorBoundary({ children: "child", fallback: null, onError });
    const err = new Error("Error creating WebGL context.");
    boundary.state = ErrorBoundary.getDerivedStateFromError(err);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    boundary.componentDidCatch(err);
    spy.mockRestore();
    expect(onError).toHaveBeenCalledWith(err);
    expect(boundary.render()).toBeNull();
  });

  it("still shows the full-screen panel when unscoped", () => {
    const boundary = new ErrorBoundary({ children: "child" });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error("boom"));
    const out = boundary.render() as { props?: { class?: string } };
    expect(out?.props?.class).toBe("error-boundary-screen");
  });

  it("passes children through when nothing threw", () => {
    const boundary = new ErrorBoundary({ children: "child", fallback: null });
    expect(boundary.render()).toBe("child");
  });
});

describe("supportsWebGL", () => {
  it("reports false without a DOM instead of throwing", () => {
    expect(supportsWebGL()).toBe(false);
  });
});
