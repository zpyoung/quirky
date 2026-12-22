import type { WorktreeSetupLaunch } from '../../shared/worktree/launch-types'

export type HooksApi = {
  createIssueCommandRunner: (args: {
    repoId: string
    worktreePath: string
    command: string
  }) => Promise<WorktreeSetupLaunch>
}
