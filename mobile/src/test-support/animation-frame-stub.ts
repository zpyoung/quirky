import { vi } from 'vitest'

/** Node has no animation frames. Call after `vi.useFakeTimers()`; each comes `interval` ms after its request. */
export function stubAnimationFrames(): { interval: number } {
  const frames = { interval: 16 }
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) =>
    setTimeout(callback, frames.interval)
  )
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  return frames
}
