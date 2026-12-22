import { getWindowParkVisible } from '@/lib/window-park-visibility'

export const PLUGIN_VIEW_WAIT_SECONDS = 10

const TICK_MS = 1000

/** Calls `onOver` once a visible, awake window has waited the limit; returns what cancels it. */
export function startPluginChatViewWaitLimit(onOver: () => void): () => void {
  let left = PLUGIN_VIEW_WAIT_SECONDS * 1000
  let timer: ReturnType<typeof setTimeout>
  // counted in ticks rather than by the clock, so a sleep adds one tick at most
  const tick = (): void => {
    left -= getWindowParkVisible() ? TICK_MS : 0
    if (left <= 0) {
      onOver()
    } else {
      timer = setTimeout(tick, TICK_MS)
    }
  }
  timer = setTimeout(tick, TICK_MS)
  return () => clearTimeout(timer)
}
