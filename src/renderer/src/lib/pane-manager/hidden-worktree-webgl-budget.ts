// Track hidden worktree surfaces so their WebGL drawing buffers release after
// HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS (30s) while keeping the WebGL2 context and glyph atlas warm.
// Active surfaces stay excluded so a worktree switch never reallocates;
// released canvases restore synchronously inside ResizeObserver before first paint (~0.1-0.2ms).
const releasableHiddenSurfaces = new WeakSet<Element>()

export function noteWorktreeSurfaceVisibility(
  surface: Element | null,
  isWarmOrActive: boolean
): void {
  if (!surface) {
    return
  }
  if (isWarmOrActive) {
    releasableHiddenSurfaces.delete(surface)
    return
  }
  releasableHiddenSurfaces.add(surface)
}

export function forgetHiddenWorktreeSurface(surface: Element | null): void {
  if (surface) {
    releasableHiddenSurfaces.delete(surface)
  }
}

export function canReleaseHiddenWorktreeWebglBacking(surface: Element): boolean {
  // Unknown surfaces (e.g. before the first visibility effect) stay protected.
  return releasableHiddenSurfaces.has(surface)
}
