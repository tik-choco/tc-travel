// Cheap, side-effect-free WebGL probe the orchestrator gates the globe on —
// when this returns false the SVG WorldMap ships instead. It asks for WebGL2
// only, because three.js no longer runs on WebGL1. The throwaway
// context is explicitly released so the probe never counts against the
// browser's live-context budget.

export function supportsWebGL(): boolean {
  try {
    if (typeof document === "undefined" || typeof WebGL2RenderingContext === "undefined") return false;
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
