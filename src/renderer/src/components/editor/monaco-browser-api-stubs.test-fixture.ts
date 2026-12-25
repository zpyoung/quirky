import { vi } from 'vitest'

/** What a real Monaco diff editor needs to mount in happy-dom; undo with vi.restoreAllMocks and vi.unstubAllGlobals. */
export function stubMonacoBrowserApis(): void {
  // happy-dom has no canvas or module workers; the diff computation never needs to finish here.
  const members = new Map<PropertyKey, unknown>([
    ['webkitBackingStorePixelRatio', 1],
    ['measureText', (value: string) => ({ width: value.length * 8 })]
  ])
  const context = new Proxy(
    {},
    { get: (_target, key) => (members.has(key) ? members.get(key) : () => {}) }
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco only measures text and paints rulers here; painting is a no-op.
    context as unknown as CanvasRenderingContext2D
  )
  vi.stubGlobal(
    'Worker',
    class {
      postMessage(): void {}
      terminate(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
    }
  )
}
