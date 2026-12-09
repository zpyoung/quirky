import { useState } from 'react'
import type { TerminalRecord } from './mobile-terminal-records'

export function useMountedTerminalHandles(
  terminals: readonly Pick<TerminalRecord, 'handle'>[],
  activeHandle: string | null,
  frameShown: boolean
): readonly string[] {
  const [visited, setVisited] = useState<readonly string[]>([])
  if (!frameShown) {
    if (visited.length > 0) {
      setVisited([])
    }
    return visited
  }
  if (!activeHandle || visited[0] === activeHandle) {
    return visited
  }
  const mounted = [
    activeHandle,
    ...visited.filter(
      (handle) =>
        handle !== activeHandle && terminals.some((terminal) => terminal.handle === handle)
    )
  ].slice(0, 3)
  setVisited(mounted)
  return mounted
}
