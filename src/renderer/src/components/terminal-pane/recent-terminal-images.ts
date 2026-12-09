import type { Terminal } from '@xterm/xterm'
import { isWindowsAbsolutePathLike } from '../../../../shared/cross-platform-path'
import { isImageDropPath } from './terminal-drop-image-path'

export type RecentTerminalImage = {
  path: string
  pasted: boolean
  addedAt: number
}

const MAX_RECENT_IMAGES = 4
const EMPTY: readonly RecentTerminalImage[] = []
const entries = new WeakMap<Terminal, readonly RecentTerminalImage[]>()
const listeners = new WeakMap<Terminal, Set<() => void>>()

export function getRecentTerminalImages(terminal: Terminal): readonly RecentTerminalImage[] {
  return entries.get(terminal) ?? EMPTY
}

export function subscribeToRecentTerminalImages(
  terminal: Terminal,
  listener: () => void
): () => void {
  const subscribers = listeners.get(terminal) ?? new Set()
  subscribers.add(listener)
  listeners.set(terminal, subscribers)
  return () => {
    subscribers.delete(listener)
  }
}

/** Remembers a local image the terminal just received so its pane header can preview it. */
export function recordRecentTerminalImage(terminal: Terminal, path: string, pasted = false): void {
  if ((!path.startsWith('/') && !isWindowsAbsolutePathLike(path)) || !isImageDropPath(path)) {
    return
  }
  const previous = getRecentTerminalImages(terminal).filter((image) => image.path !== path)
  entries.set(
    terminal,
    [{ path, pasted, addedAt: Date.now() }, ...previous].slice(0, MAX_RECENT_IMAGES)
  )
  listeners.get(terminal)?.forEach((listener) => listener())
}
