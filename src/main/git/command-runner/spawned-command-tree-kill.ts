import type { ChildProcess } from 'node:child_process'

export function killSpawnedCommandTree(child: ChildProcess): Promise<void> {
  child.kill()
  return Promise.resolve()
}
