import { setProcessTreeKillGate } from '@quirky/process-host/process-tree-kill-gate'
import { recordSelfInitiatedTreeKill } from './crash-reporting/self-initiated-tree-kill-log'

/** Records every tree kill process-host issues from Electron main; it never refuses one. */
export function installMainProcessTreeKillRecording(): void {
  setProcessTreeKillGate((kill) => {
    try {
      recordSelfInitiatedTreeKill(kill)
    } catch {
      // Recording must never turn a successful termination into a failed one.
    }
    return true
  })
}
