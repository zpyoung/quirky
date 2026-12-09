import { inspectRuntimeTerminalProcess } from '@/runtime/runtime-terminal-inspection'
import { isRemoteRuntimePtyId } from '../../../shared/remote-runtime-pty-id'
import { isShellProcess } from '../../../shared/shell-process-detection'

/** Only a fresh read showing a bare shell in the foreground proves the agent exited; anything else submits. */
export async function shellReplacedAgentInPty(ptyId: string): Promise<boolean> {
  // a remote runtime would pay a full remote inspection for no evidence
  if (isRemoteRuntimePtyId(ptyId)) {
    return false
  }
  try {
    const inspection = await inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true })
    if ('verdict' in inspection && inspection.verdict === 'unverifiable') {
      return false
    }
    return (
      inspection.foregroundProcess !== null &&
      isShellProcess(inspection.foregroundProcess) &&
      inspection.hasChildProcesses !== true
    )
  } catch {
    return false
  }
}
