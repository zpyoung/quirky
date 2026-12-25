import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import {
  OBJECTIVE_ALL_WORKSPACE_PATHS_GLOB,
  isObjectiveConcreteWorkspacePath
} from '../../shared/fork-heimdall-objective/contract-types'
import {
  objectivePathMatchesTerritory,
  type ObjectivePlanTask
} from '../../shared/fork-heimdall-objective/plan-schema'
import type {
  ObjectiveRequirement,
  RequirementMapping
} from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  REQUIREMENT_VERIFICATION_VERSION,
  type RequirementResult
} from '../../shared/fork-heimdall-objective/requirement-verification'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { CheckExpectation, CheckInput } from '../../packages/plugin-sdk/check-results'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { objectiveResultDigest } from './execution-context'
import { observeGitWorktreeManifest } from './git-worktree-content-digest'
import {
  observeObjectiveWorkspaceManifest,
  type ObjectiveWorkspaceManifestEntry
} from './objective-workspace-manifest'

export type RequirementTree = readonly ObjectiveWorkspaceManifestEntry[]

const WHOLE_WORKSPACE = [OBJECTIVE_ALL_WORKSPACE_PATHS_GLOB]
const LINE_SUFFIX = /:\d+(?:-\d+)?$/u

/** Reads content the same way before and after a commit, so committing unchanged work keeps its proof. */
export async function observeRequirementTree(
  target: ObjectiveWorkspaceTarget
): Promise<RequirementTree> {
  return target.kind === 'git'
    ? await observeGitWorktreeManifest(target)
    : await observeObjectiveWorkspaceManifest(target)
}

function entriesInScope(tree: RequirementTree, scope: readonly string[]): RequirementTree {
  return scope.includes(OBJECTIVE_ALL_WORKSPACE_PATHS_GLOB)
    ? tree
    : tree.filter(
        ({ path }) =>
          // no glob can name such a path, so it counts everywhere rather than nowhere
          !isObjectiveConcreteWorkspacePath(path) || objectivePathMatchesTerritory(path, scope)
      )
}

export function requirementInputDigest(tree: RequirementTree, scope: readonly string[]): string {
  return objectiveResultDigest([
    scope,
    entriesInScope(tree, scope).map(({ path, fingerprint }) => [path, fingerprint])
  ])
}

/**
 * The whole workspace, unless the reviewer named its inputs and every mapped task named its own. Only
 * a pass is narrowed: nobody knows which files would close a gap.
 */
export function requirementInputScope(
  result: Pick<RequirementResult, 'verdict' | 'inputs' | 'evidence'>,
  taskTerritory: readonly string[] | null,
  tree: RequirementTree
): readonly string[] {
  if (result.verdict !== 'met' || !result.inputs || taskTerritory === null) {
    return WHOLE_WORKSPACE
  }
  const files = result.evidence
    .filter(({ kind }) => kind === 'file')
    .map(({ ref }) => ref.replace(LINE_SUFFIX, ''))
  const scope = [...new Set([...result.inputs, ...taskTerritory, ...files])].sort()
  return files.every(isObjectiveConcreteWorkspacePath) && entriesInScope(tree, scope).length > 0
    ? scope
    : WHOLE_WORKSPACE
}

export type RequirementCheckBinding = {
  digest: string
  /** What the plan says would prove the requirement. */
  testDigest: string
  /** Null when a mapped task does not say which files it writes. */
  taskTerritory: string[] | null
  /** One more than the corrections applied so far: a review from before a correction proves nothing after it. */
  attempt: number
}

export type RequirementCheckContext = Pick<
  CheckExpectation,
  'member' | 'configDigest' | 'environment'
>

export function requirementCheckBinding(
  requirement: Pick<ObjectiveRequirement, 'id' | 'digest' | 'verification'>,
  plan: readonly ObjectivePlanTask[],
  mappings: readonly RequirementMapping[],
  appliedRepairs = 0
): RequirementCheckBinding {
  const mapped = mappings.filter(({ requirements }) =>
    requirements.some(({ id }) => id === requirement.id)
  )
  const tasks = plan.filter(({ taskKey }) => mapped.some((mapping) => mapping.taskKey === taskKey))
  return {
    digest: requirement.digest,
    testDigest: objectiveResultDigest([
      requirement.verification,
      mapped.map(({ taskKey, criterionIndex }) => {
        const criteria = plan.find((task) => task.taskKey === taskKey)?.criteria ?? []
        return [
          taskKey,
          criterionIndex,
          (criterionIndex === null
            ? criteria
            : criteria.slice(criterionIndex, criterionIndex + 1)
          ).map(({ body, checkCommand }) => [body, checkCommand])
        ]
      })
    ]),
    taskTerritory: tasks.every((task) => task.territory !== undefined)
      ? tasks.flatMap((task) => task.territory ?? [])
      : null,
    attempt: appliedRepairs + 1
  }
}

export function requirementCheckContext(
  enrollment: Pick<WatcherEnrollment, 'watcherId' | 'executionHostId'>,
  contract: Pick<ObjectiveEnrollmentPayload, 'gates'>
): RequirementCheckContext {
  return {
    member: { key: enrollment.watcherId, host: enrollment.executionHostId },
    configDigest: objectiveResultDigest([
      'independent-review',
      REQUIREMENT_VERIFICATION_VERSION,
      contract.gates ?? []
    ]),
    environment: `${process.platform}-${process.arch}`
  }
}

export function requirementCheckExpectation(
  requirementId: string,
  binding: Pick<RequirementCheckBinding, 'digest' | 'testDigest' | 'attempt'>,
  { member, configDigest, environment }: RequirementCheckContext,
  input: CheckInput
): CheckExpectation {
  return {
    version: 1,
    checkId: `requirement:${requirementId}`,
    member,
    configDigest,
    environment,
    input,
    testDigest: binding.testDigest,
    requirementRevision: binding.digest,
    grant: null,
    attempt: binding.attempt
  }
}
