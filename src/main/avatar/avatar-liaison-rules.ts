import { workstreamRepoId } from '../../shared/avatar/avatar-rules'
import type { AvatarRule } from '../../shared/avatar/avatar-types'
import type { WorkstreamAvatarRuleSource } from '../fork-workstreams/workstream-avatar-rules'

/**
 * Reads this host's avatar rules for a local workstream, scoped by the same repo and project the
 * gate reads for a workstream target: the one repo its worktrees share, and the project holding it.
 */
export function createWorkstreamAvatarRuleSource(deps: {
  activeRules(): AvatarRule[]
  listProjects(): readonly { id: string; sourceRepoIds: readonly string[] }[]
}): WorkstreamAvatarRuleSource {
  return (workstream) => {
    const repoId = workstreamRepoId(workstream.members)
    const projectId =
      repoId === null
        ? null
        : (deps.listProjects().find((project) => project.sourceRepoIds.includes(repoId))?.id ??
          null)
    return {
      rules: deps.activeRules(),
      context: { workstreamId: workstream.id, repoId, projectId }
    }
  }
}
