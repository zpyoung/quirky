import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { AgentSessionRecordStore } from './agent-session-record-store'
import { agentSessionPinnedLaunchDirectory } from './agent-session-record-launch-directory'
import { isFloatingWorkspaceId } from '../../shared/floating-workspace-worktree'

/** A pinned launch directory disappeared; resuming elsewhere would change the chat's context. */
export function agentSessionLaunchFolderMissing(
  launchDirectory: string
): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(
    new Error(`the folder this chat ran in no longer exists: ${launchDirectory}`),
    { reason: 'launchFolderMissing' }
  )
}

export type AgentSessionLaunchDirectoryDeps = {
  store: Pick<AgentSessionRecordStore, 'pinLaunchDirectory'>
  /** Absolute path of a workspace on this host, by the workspace's current directory policy. */
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    // Only absence means the folder is gone; a permission or I/O failure is reported as itself.
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

/** Adopted subfolder and floating chats keep their pin. Unpinned worktrees and folders resolve by
 * id; legacy unpinned floating records are repaired on first launch. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord
): Promise<string> {
  const pinned = agentSessionPinnedLaunchDirectory(record)
  if (pinned !== undefined) {
    if (!(await isDirectory(pinned))) {
      throw agentSessionLaunchFolderMissing(pinned)
    }
    return pinned
  }
  const resolved = await deps.resolveWorkspacePath(record.location.workspaceId)
  if (isFloatingWorkspaceId(record.location.workspaceId) && record.launchDirectory === undefined) {
    try {
      await deps.store.pinLaunchDirectory(record.sessionId, resolved)
    } catch (error) {
      // Bookkeeping must not gate the launch; an unpinned record is pinned by its next launch.
      console.warn('[agent-session] launch directory pin failed', record.sessionId, error)
    }
  }
  return resolved
}
