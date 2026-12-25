import { getProjectIdentityKey } from '../../../shared/project-host-setup-projection'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import { getStructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-registry'

/** Only for a key that names nothing again. Never throws: a removal goes on without it. */
function forgetProject(key: string): void {
  try {
    getStructuredAgentSessionHost()?.projectKnowledge.forgetProject(key)
  } catch (error) {
    console.warn(`[project-knowledge] dropping what ${key} learned failed:`, error)
  }
}

/** A folder is a project of its own, so what its chats learned goes with it. A worktree's stays. */
export function forgetRemovedFolderKnowledge(workspaceId: string): void {
  if (parseWorkspaceKey(workspaceId)?.type === 'folder') {
    forgetProject(workspaceId)
  }
}

/** A project with a remote gets the same ID when it is added again, so only one without is dropped. */
export function forgetRemovedRepoKnowledge(repoId: string): void {
  forgetProject(`project:${getProjectIdentityKey({ id: repoId })}`)
}
