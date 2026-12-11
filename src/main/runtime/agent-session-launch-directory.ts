import { realpath, stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { isDescendantOrEqual } from '../ipc/filesystem-path-containment'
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

async function resolvePinnedWorkspaceDirectory(workspace: string, pinned: string): Promise<string> {
  const canonicalRoot = await realpath(workspace)
  let canonicalPin: string
  try {
    canonicalPin = await realpath(pinned)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      throw agentSessionLaunchFolderMissing(pinned)
    }
    throw error
  }
  if (!isDescendantOrEqual(canonicalPin, canonicalRoot)) {
    throw new AgentSessionPreSpawnError(
      new Error(`the folder this chat ran in is no longer inside its workspace: ${pinned}`),
      { reason: 'launchFolderMissing' }
    )
  }
  return canonicalPin
}

/** Adopted subfolder and floating chats keep their pin. Unpinned worktrees and folders resolve by
 * id; legacy unpinned floating records are repaired on first launch. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord
): Promise<string> {
  const pinned = agentSessionPinnedLaunchDirectory(record)
  const floating = isFloatingWorkspaceId(record.location.workspaceId)
  if (pinned !== undefined) {
    const directory = floating
      ? pinned
      : await resolvePinnedWorkspaceDirectory(
          await deps.resolveWorkspacePath(record.location.workspaceId),
          pinned
        )
    if (!(await isDirectory(directory))) {
      throw agentSessionLaunchFolderMissing(pinned)
    }
    return directory
  }
  const resolved = await deps.resolveWorkspacePath(record.location.workspaceId)
  if (floating) {
    try {
      await deps.store.pinLaunchDirectory(record.sessionId, resolved)
    } catch (error) {
      // Bookkeeping must not gate the launch; an unpinned record is pinned by its next launch.
      console.warn('[agent-session] launch directory pin failed', record.sessionId, error)
    }
  }
  return resolved
}
