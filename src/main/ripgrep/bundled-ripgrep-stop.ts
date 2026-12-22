import { killSpawnedRipgrepProcess } from '../../shared/ripgrep-process-availability'
import type { ChildProcessHandle } from '@quirky/process-host/process-spec'

const stoppingChildren = new WeakSet<ChildProcessHandle>()

export function stopBundledRipgrep(child: ChildProcessHandle): void {
  if (stoppingChildren.has(child)) {
    return
  }
  stoppingChildren.add(child)
  killSpawnedRipgrepProcess(child)
}
