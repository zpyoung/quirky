import { isFolderRepo } from '../../../../../../shared/repo-kind'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { Repo } from '../../../../../../shared/repo-types'

export async function assertOrchestrationWorktreeCreationSupported(args: {
  runtime: QuirkyRuntimeService
  repoSelector: string
  existingPlacement: string
}): Promise<Repo> {
  const repo = await args.runtime.showRepo(args.repoSelector)
  if (!isFolderRepo(repo)) {
    return { ...repo }
  }
  throw new OrchestrationError(
    'invalid_argument',
    `Folder projects cannot create orchestration worktrees; use ${args.existingPlacement}.`
  )
}
