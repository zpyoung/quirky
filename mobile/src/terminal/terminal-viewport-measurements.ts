export type TerminalViewportDims = { readonly cols: number; readonly rows: number }
type Measurement = { dims: TerminalViewportDims; fresh: boolean }

/** A hidden pane keeps its last grid without supplying the dimensions for another pane. */
export class TerminalViewportMeasurements {
  private readonly byHandle = new Map<string, Measurement>()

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

  forget(handle: string): void {
    this.byHandle.delete(handle)
  }

  clear(): void {
    this.byHandle.clear()
  }
}
