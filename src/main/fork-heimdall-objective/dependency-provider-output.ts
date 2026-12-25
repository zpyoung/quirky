import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import type { ObjectiveNodeProjection } from '../../shared/fork-heimdall-objective/detail-types'
import { objectiveGitCommandForTarget, type ObjectiveWorkspaceTarget } from './content-identity'
import { findObjectiveWorkerEvidence } from './execution-context'
import type { ObjectiveStore } from './objective-store'
import type { StoredDependencyWait } from './objective-store-dependency-waits'
import { existingContainedPaths } from './observed-workspace-changes'

type ProviderLookup = {
  objectiveStore: ObjectiveStore
  ledger: WatcherLedger
  wait: Pick<StoredDependencyWait, 'watcherId' | 'revisionId' | 'providerTaskKey'>
}

/** What the applied provider says it changed, or null while it has not been applied. */
export function providerDispatchReport({
  objectiveStore,
  ledger,
  wait
}: ProviderLookup): { files: readonly string[]; summary: string | null } | null {
  const dispatchId = providerNode(objectiveStore, wait)?.dispatchId
  if (!dispatchId) {
    return null
  }
  const report = objectiveStore.dispatchForId(wait.watcherId, dispatchId)?.report
  return report
    ? { files: report.filesModified, summary: report.summary }
    : {
        files: findObjectiveWorkerEvidence(ledger, dispatchId)?.filesModified ?? [],
        summary: null
      }
}

function providerNode(
  objectiveStore: ObjectiveStore,
  wait: ProviderLookup['wait']
): ObjectiveNodeProjection | undefined {
  return objectiveStore
    .project(wait.watcherId)
    .nodes.find(
      (node) => node.revisionId === wait.revisionId && node.taskKey === wait.providerTaskKey
    )
}

/**
 * Checks what a finished provider really left behind: each required file must be one it changed and
 * must exist now. A plan that marks the provider done is not enough.
 */
export async function providerOutputIsPresent(
  args: ProviderLookup & {
    target: ObjectiveWorkspaceTarget
    wait: Pick<StoredDependencyWait, 'requiredPaths' | 'isolated'>
  }
): Promise<boolean> {
  const { target, wait } = args
  const files = providerDispatchReport(args)?.files ?? []
  if (
    !wait.requiredPaths.every((path) =>
      files.some((file) => file === path || file.startsWith(`${path}/`))
    )
  ) {
    return false
  }
  if (!wait.isolated) {
    const present = await existingContainedPaths(target, new Set(wait.requiredPaths))
    return present.size === wait.requiredPaths.length
  }
  const runGit = objectiveGitCommandForTarget(target)
  const found = await Promise.all(
    wait.requiredPaths.map((path) => runGit(['ls-tree', '--name-only', 'HEAD', '--', path]))
  )
  return found.every(({ stdout }) => stdout.length > 0)
}
