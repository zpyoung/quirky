import type { TerminalFrame } from './terminal-webview-messages'

export type TerminalViewportDims = { readonly cols: number; readonly rows: number }
type Measurement = { dims?: TerminalViewportDims; frame?: TerminalFrame; fresh: boolean }

/** A hidden pane keeps its last grid without supplying the dimensions for another pane. */
export class TerminalViewportMeasurements {
  private readonly byHandle = new Map<string, Measurement>()

  frame(handle: string): TerminalFrame | null {
    return this.byHandle.get(handle)?.frame ?? null
  }

  recordFrame(handle: string, frame: TerminalFrame): void {
    const measurement = this.byHandle.get(handle)
    if (!measurement) {
      this.byHandle.set(handle, { frame, fresh: false })
    } else if (
      !measurement.frame ||
      measurement.frame.width !== frame.width ||
      measurement.frame.height !== frame.height
    ) {
      measurement.frame = frame
      measurement.fresh = false
    }
  }

  latest(handle: string): TerminalViewportDims | undefined {
    return this.byHandle.get(handle)?.dims
  }

  fresh(handle: string): TerminalViewportDims | undefined {
    const measurement = this.byHandle.get(handle)
    return measurement?.fresh ? measurement.dims : undefined
  }

  record(handle: string, dims: TerminalViewportDims): void {
    const measurement = this.byHandle.get(handle)
    if (measurement) {
      measurement.dims = dims
      measurement.fresh = true
    } else {
      this.byHandle.set(handle, { dims, fresh: true })
    }
  }

  invalidate(handle: string): void {
    const measurement = this.byHandle.get(handle)
    if (measurement) {
      measurement.fresh = false
    }
  }

  invalidateAll(): void {
    for (const measurement of this.byHandle.values()) {
      measurement.fresh = false
    }
  }

  forgetGrid(handle: string): void {
    const measurement = this.byHandle.get(handle)
    if (measurement) {
      measurement.dims = undefined
      measurement.fresh = false
    }
  }

  forget(handle: string): void {
    this.byHandle.delete(handle)
  }

  clearGrids(): void {
    for (const measurement of this.byHandle.values()) {
      measurement.dims = undefined
      measurement.fresh = false
    }
  }
}
