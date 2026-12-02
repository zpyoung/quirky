import { parseWorkspaceKey } from '../../shared/workspace-scope'
import type { SupervisedWorkstreams } from './workstream-supervisor'

function memberWorkspaceId(workspaceKey: string): string {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type === 'folder') {
    return `folder:${scope.folderWorkspaceId}`
  }
  return scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
}

/**
 * A synchronous view of which workspaces hold workers of an active workstream, for the
 * notification gates that cannot wait on the service. The orchestrator's home is not one of them.
 */
export class WorkstreamMemberIndex {
  private workspaces = new Set<string>()
  private stopChanges: (() => void) | null = null

  constructor(
    private readonly service: Pick<SupervisedWorkstreams, 'list' | 'get' | 'onChanged'>
  ) {}

  async start(): Promise<void> {
    this.stopChanges ??= this.service.onChanged(() => void this.refresh())
    await this.refresh()
  }

  stop(): void {
    this.stopChanges?.()
    this.stopChanges = null
  }

  /** Accepts a worktree id, a `worktree:` key or a `folder:` key. */
  isMemberWorkspace(workspaceId: string): boolean {
    return this.workspaces.has(memberWorkspaceId(workspaceId))
  }

  private async refresh(): Promise<void> {
    const next = new Set<string>()
    for (const summary of await this.service.list({})) {
      try {
        for (const member of this.service.get(summary.id).workstream.members) {
          next.add(memberWorkspaceId(member.workspaceKey))
        }
      } catch {
        // a workstream that vanished between the list and the read has no members to count
      }
    }
    this.workspaces = next
  }
}
