import { useState } from 'react'
import type { TerminalRecord } from './mobile-terminal-records'

export function useMountedTerminalHandles(
  terminals: readonly Pick<TerminalRecord, 'handle'>[],
  visibleHandles: readonly string[],
  frameShown: boolean
): readonly string[] {
  const [visited, setVisited] = useState<readonly string[]>([])
  if (!frameShown) {
    if (visited.length > 0) {
      setVisited([])
    }
    return visited
  }
  if (
    !visibleHandles.length ||
    visibleHandles.every((handle, index) => visited[index] === handle)
  ) {
    return visited
  }
  const mounted = [
    ...visibleHandles,
    ...visited.filter(
      (handle) =>
        !visibleHandles.includes(handle) && terminals.some((terminal) => terminal.handle === handle)
    )
  ].slice(0, 3)
  setVisited(mounted)
  return mounted
}
