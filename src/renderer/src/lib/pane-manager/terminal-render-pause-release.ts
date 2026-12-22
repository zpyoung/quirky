import type { IDisposable, Terminal } from '@xterm/xterm'

/**
 * Forces a full synchronous repaint through xterm's RenderService even when its
 * IntersectionObserver still reports the screen element as not intersecting.
 *
 * Why: on tab/worktree reveal the pane is DOM-visible but xterm's own
 * observer callback can lag a frame (worse under load), leaving
 * `RenderService._isPaused === true`. While paused, `refreshRows` early-returns
 * and only latches `_needsFullRefresh`, so the reveal-repaint's
 * `terminal.refresh()` is swallowed — the freshly-cleared render model never
 * repaints and the canvas keeps compositing stale rows (classic "bottom rows
 * missing until you drag-select" symptom). We can't wait for the observer, so
 * we clear the latch and drive one synchronous full render ourselves; the
 * observer reasserts authority naturally on its next callback.
 *
 * All access is behind typeof guards: an xterm upgrade that renames these
 * internals degrades to a no-op (callers keep their existing refresh path), it
 * never throws into a render frame.
 */

type MaybeWebglRenderer = {
  renderRows?: (start: number, end: number) => void
}

type MaybePausableRenderService = {
  _isPaused?: boolean
  _needsFullRefresh?: boolean
  _pausedResizeTask?: { flush?: () => void } | null
  refreshRows?: (start: number, end: number, sync?: boolean) => void
  _renderDebouncer?: { _rowStart?: number; _rowEnd?: number }
  _renderer?: { value?: MaybeWebglRenderer | null } | MaybeWebglRenderer | null
}

type PausableRenderService = MaybePausableRenderService & {
  refreshRows: (start: number, end: number, sync?: boolean) => void
}

type TerminalWithRenderService = {
  rows?: number
  _core?: {
    _renderService?: MaybePausableRenderService
    coreService?: { decPrivateModes?: { synchronizedOutput?: boolean } }
    _coreService?: { decPrivateModes?: { synchronizedOutput?: boolean } }
  }
}

/**
 * Clears xterm's observer-pause latches and runs the renderer resize xterm parked
 * while paused.
 *
 * Why the flush: `RenderService.handleResize` under `_isPaused` only parks the
 * WebGL renderer's own resize on an idle task, and xterm flushes that task solely
 * from the observer callback gated on `_needsFullRefresh`. Clearing the latch
 * without flushing lets the present below paint the new grid through the old
 * canvas/model geometry (misplaced fragments, stray bars until a user resize).
 */
function releaseRenderPause(service: PausableRenderService): void {
  // Why: leave the latch as if the pending full refresh was serviced — we are
  // about to service it — so the observer's next callback doesn't queue a
  // redundant second full repaint.
  service._isPaused = false
  service._needsFullRefresh = false
  runParkedRendererResize(service)
}

function runParkedRendererResize(service: MaybePausableRenderService): void {
  try {
    service._pausedResizeTask?.flush?.()
  } catch {
    // Why: a resize that throws mid-dispose must not block the present.
  }
}

/**
 * Keeps a paused renderer's canvas height in step with the grid. xterm sizes its scroll area from
 * that height, so a stale taller one clamps a follow-to-bottom short of the last row, and xterm
 * then holds the pane there as if the user had scrolled up.
 */
export function resizePausedRendererWithGrid(terminal: Pick<Terminal, 'onResize'>): IDisposable {
  return terminal.onResize(() => {
    const service = getRenderService(terminal)
    if (service?._isPaused === true) {
      runParkedRendererResize(service)
    }
  })
}

function getRenderService(terminal: unknown): PausableRenderService | null {
  const service = (terminal as TerminalWithRenderService | null)?._core?._renderService
  return service && typeof service.refreshRows === 'function'
    ? (service as PausableRenderService)
    : null
}

/**
 * If xterm's renderer is paused (observer hasn't caught up to the reveal),
 * clear the pause latch and force a synchronous full-viewport repaint.
 * Returns true when it drove the render, false when it left the terminal
 * untouched (not paused, or internals unavailable) so the caller can fall back
 * to its normal `terminal.refresh()`.
 */
export function forceRepaintThroughRenderPause(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  if (!service || service._isPaused !== true) {
    return false
  }

  const rows = (terminal as TerminalWithRenderService).rows
  if (typeof rows !== 'number' || rows < 1) {
    return false
  }

  releaseRenderPause(service)
  try {
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    return false
  }
}

type RenderObservableTerminal = {
  onRender?: (listener: () => void) => { dispose: () => void }
}

// terminals whose WebGL canvas was emptied while paused, mapped to the render listener that clears the mark
const unpaintedCanvasTerminals = new WeakMap<object, { dispose: () => void }>()

function hasUnpaintedCanvas(terminal: unknown): terminal is object {
  return typeof terminal === 'object' && terminal !== null && unpaintedCanvasTerminals.has(terminal)
}

function forgetUnpaintedCanvas(terminal: unknown): void {
  if (typeof terminal !== 'object' || terminal === null) {
    return
  }
  unpaintedCanvasTerminals.get(terminal)?.dispose()
  unpaintedCanvasTerminals.delete(terminal)
}

function rememberUnpaintedCanvas(terminal: unknown): void {
  if (typeof terminal !== 'object' || terminal === null || unpaintedCanvasTerminals.has(terminal)) {
    return
  }
  const observable: RenderObservableTerminal = terminal
  if (typeof observable.onRender !== 'function') {
    return
  }
  unpaintedCanvasTerminals.set(
    terminal,
    observable.onRender(() => forgetUnpaintedCanvas(terminal))
  )
}

/**
 * Requests a full viewport while preserving a TUI's synchronized-output frame.
 *
 * Why: ordinary reveal must not publish a half-built DEC 2026 frame. Routing
 * through RenderService keeps the previous canvas coherent and arms xterm's
 * bounded safety timeout if the TUI never closes the frame.
 */
export function requestFullViewportPresent(terminal: unknown): boolean {
  if (hasUnpaintedCanvas(terminal)) {
    // nothing coherent to preserve: the canvas was emptied while paused and has not painted since
    return forceFullViewportPresent(terminal)
  }
  const service = getRenderService(terminal)
  if (!service) {
    return false
  }
  const rows = (terminal as TerminalWithRenderService).rows
  if (typeof rows !== 'number' || rows < 1) {
    return false
  }

  const paused = service._isPaused === true
  if (!paused && !isSynchronizedOutputHeld(terminal)) {
    return false
  }

  if (paused) {
    releaseRenderPause(service)
  }

  try {
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    return false
  }
}

function getRenderer(service: MaybePausableRenderService): MaybeWebglRenderer | null {
  const holder = service._renderer
  if (!holder) {
    return null
  }
  if (typeof (holder as MaybeWebglRenderer).renderRows === 'function') {
    return holder as MaybeWebglRenderer
  }
  const wrapped = (holder as { value?: MaybeWebglRenderer | null }).value
  return wrapped ?? null
}

export function isSynchronizedOutputHeld(terminal: unknown): boolean {
  const core = (terminal as TerminalWithRenderService)._core
  return (
    (core?.coreService?.decPrivateModes ?? core?._coreService?.decPrivateModes)
      ?.synchronizedOutput === true
  )
}

/** Paints an unpaused viewport now: a replacement canvas is blank until it paints, and a DEC 2026 frame parsed before a scheduled paint would hold it blank until the frame closes. */
export function paintReplacementCanvasNow(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the optional rows count is read, behind typeof guards.
  const rows = (terminal as TerminalWithRenderService | null)?.rows
  if (!service || service._isPaused === true || typeof rows !== 'number' || rows < 1) {
    return false
  }
  // This paint covers the full refresh attach queued; drop it first so the next frame repaints only what the paint itself requests (selection restore, later output).
  const debouncer = service._renderDebouncer
  const queued = debouncer && { start: debouncer._rowStart, end: debouncer._rowEnd }
  if (debouncer) {
    debouncer._rowStart = undefined
    debouncer._rowEnd = undefined
  }
  try {
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    // A pane disposed mid-rebuild keeps its scheduled refresh.
    if (debouncer && queued) {
      debouncer._rowStart = queued.start
      debouncer._rowEnd = queued.end
    }
    return false
  }
}

/** A new or resized WebGL canvas holds no frame to keep, so DEC 2026 must not leave it blank until the frame closes. A paused one paints on its reveal present instead. */
export function presentEmptiedCanvas(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  if (!service) {
    return false
  }
  if (service._isPaused === true) {
    rememberUnpaintedCanvas(terminal)
    return false
  }
  if (!isSynchronizedOutputHeld(terminal)) {
    return false
  }
  return forceFullViewportPresent(terminal)
}

/**
 * One synchronous full-viewport present when xterm would otherwise swallow it:
 * IntersectionObserver pause, or DEC 2026 synchronized output.
 *
 * Why so few callers: painting mid DEC 2026 publishes a half-built TUI frame.
 * Only a keystroke echo inside a held frame and the replay hold cap may do
 * that; reveals and recovery use requestFullViewportPresent.
 *
 * Why not on every paint: a forced renderer.renderRows on a fresh, unpaused
 * splash paints before cell metrics settle and leaves a 1px black gutter under
 * a TUI composer — production never does that. Callers fall back to
 * terminal.refresh() for the normal path. Revealing a hidden-released, new or resized
 * WebGL canvas is the exception: it holds no coherent frame to keep, so it forces one paint.
 */
export function forceFullViewportPresent(terminal: unknown): boolean {
  const service = getRenderService(terminal)
  if (!service) {
    return false
  }
  const rows = (terminal as TerminalWithRenderService).rows
  if (typeof rows !== 'number' || rows < 1) {
    return false
  }

  const paused = service._isPaused === true
  const syncHeld = isSynchronizedOutputHeld(terminal)
  if (!paused && !syncHeld) {
    return false
  }

  if (paused) {
    releaseRenderPause(service)
  }

  const renderer = getRenderer(service)
  try {
    // Why: a new TUI tab is often still paused (observer lag). Painting
    // via renderer.renderRows skips RenderService's dimension clamp and draws
    // 1px short of the composer box. Production uses refreshRows here.
    // renderer.renderRows is only for DEC 2026, which swallows refreshRows.
    if (syncHeld && typeof renderer?.renderRows === 'function') {
      renderer.renderRows(0, rows - 1)
      // renderRows skips onRender; any forced paint fills the canvas, so only one may land mid-frame
      forgetUnpaintedCanvas(terminal)
      return true
    }
    service.refreshRows(0, rows - 1, true)
    return true
  } catch {
    // Why: same as forceRepaintThroughRenderPause — leave the latch cleared so
    // the caller's terminal.refresh() fallback can still paint. Restoring
    // _isPaused would swallow that refresh until IntersectionObserver fires.
    return false
  }
}
