import type { ChildProcessHandle } from '@quirky/process-host/process-spec'
import { recordSelfInitiatedTreeKill } from '../crash-reporting/self-initiated-tree-kill-log'

/** Ends a `claude` login and everything it spawned, then runs `afterKill`. */
export function terminateClaudeProcess(child: ChildProcessHandle, afterKill: () => void): void {
  if (child.pid) {
    let signaledGroup = false
    try {
      process.kill(-child.pid)
      signaledGroup = true
    } catch {
      // The direct child remains the only safe fallback when group lookup fails.
    }
    if (signaledGroup) {
      recordSelfInitiatedTreeKill({
        pid: child.pid,
        site: 'claude-account-login-teardown',
        scope: 'posix-process-group'
      })
      afterKill()
      return
    }
  }
  child.kill()
  afterKill()
}
