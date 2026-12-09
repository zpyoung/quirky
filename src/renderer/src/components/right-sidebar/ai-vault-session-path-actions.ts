import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host'
import type { AiVaultSession } from '../../../../shared/ai-vault-types'
import { aiVaultSessionLogFilePath } from '../../../../shared/ai-vault-session-log-resource'
import { isAiVaultSyntheticSessionPath } from '../../../../shared/ai-vault-session-deletion'
import { revealInFileManager } from '@/lib/reveal-in-file-manager'

// One definition, shared with main's delete validator; re-exported here under
// the name this module's callers already use.
export { isAiVaultSyntheticSessionPath as isSyntheticAiVaultSessionPath }

export function canUseLocalAiVaultSessionPathActions(
  executionHostId: ExecutionHostId | null | undefined
): boolean {
  // Why: Electron shell open/reveal APIs only validate paths on this computer;
  // SSH session history exposes paths that exist on the remote host instead.
  return normalizeExecutionHostId(executionHostId) === LOCAL_EXECUTION_HOST_ID
}

/** File viewing needs a conversation resource on this computer, not a session storage locator. */
export function canOpenAiVaultSessionLogInQuirky(
  session: Pick<AiVaultSession, 'agent' | 'filePath' | 'executionHostId'>
): boolean {
  return (
    canUseLocalAiVaultSessionPathActions(session.executionHostId) &&
    aiVaultSessionLogFilePath(session) !== null
  )
}

/** Reveals a session's log or cwd in the OS file manager, judged by the session's own host. */
export async function revealAiVaultSessionPath(
  session: Pick<AiVaultSession, 'executionHostId'>,
  path: string | null
): Promise<void> {
  if (path) {
    await revealInFileManager(path, session.executionHostId)
  }
}
