import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import type { ObjectivePlan } from '../../shared/fork-heimdall-objective/plan-schema'
import { composeWorktreeId } from '../../shared/worktree/id'
import { isWorkerStartTaskSpecTooLarge } from '../../shared/orchestration-worker-start-prompt-budget'
import type { AnalyzerPluginHost } from '../behavior-review/analyzed-workspace'
import { limitation, readCitedAnswer, type FlowQuestion } from '../flow-queries/cited-answer'
import { codePathAccess } from '../flow-queries/code-path-access'
import { codePathSection, SUMMARY_BYTES } from '../flow-queries/code-path-section'
import type { ObjectiveSnapshotBinding } from './execution-context'

type DispatchAction = Extract<ObjectiveAction, { kind: `dispatch-${string}` }>
type PlanStore = {
  getPlan: (revisionId: string) => ObjectivePlan | null
  getPlanPatch: (patchId: string) => { report: { repair: { upsertTasks: ObjectivePlan } } } | null
  listDispatches: (
    watcherId: string
  ) => Pick<ObjectiveDispatchRecord, 'revisionId' | 'baseCommit' | 'createdAtMs'>[]
}
type Enrollment = Pick<
  ObjectiveSnapshotBinding['enrollment'],
  'watcherId' | 'repoId' | 'worktreeId' | 'workspacePath'
>
type Contract = Pick<ObjectiveSnapshotBinding['contract'], 'flowQueries' | 'workspaceKind'>

const READER = { kind: 'desktop', subject: 'heimdall' } as const
const MAX_PATHS = 3
const NOTE = '(read-only evidence, not a check or a verdict):'

/** Files a plan names itself. A pattern names no single place to start from. */
function plannedPaths(plan: ObjectivePlan): string[] {
  const paths = plan.flatMap(({ declaredPaths = [] }) => declaredPaths)
  return [...new Set(paths)].filter((path) => !/[*?{[]/.test(path)).slice(0, MAX_PATHS)
}

function reviewedPlan(
  target: Extract<DispatchAction, { kind: 'dispatch-plan-review' }>['target'],
  store: PlanStore
): ObjectivePlan {
  return target.kind === 'revision'
    ? (store.getPlan(target.revisionId) ?? [])
    : (store.getPlanPatch(target.patchId)?.report.repair.upsertTasks ?? [])
}

/** The commit the first worker of a revision started from. Only parallel lanes record one. */
function revisionBaseline(store: PlanStore, watcherId: string, revisionId: string): string | null {
  const [first] = store
    .listDispatches(watcherId)
    .filter((record) => record.revisionId === revisionId)
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
  return first?.baseCommit ?? null
}

async function evidenceFor(
  action: DispatchAction,
  workspaceKind: Contract['workspaceKind'],
  { watcherId, repoId, worktreeId, workspacePath }: Enrollment,
  store: PlanStore,
  plugins: AnalyzerPluginHost | null
): Promise<string | null> {
  const workspace = { workspaceId: worktreeId ?? composeWorktreeId(repoId, workspacePath) }
  const ask = (question: FlowQuestion, maxBytes: number) =>
    readCitedAnswer({ workspace, question, maxBytes }, plugins, READER)
  switch (action.kind) {
    case 'dispatch-planner':
      return `Code paths ${NOTE}\n${await codePathAccess(workspace, plugins, READER)}`
    case 'dispatch-plan-review': {
      const paths = plannedPaths(reviewedPlan(action.target, store))
      if (paths.length === 0) {
        return null
      }
      const answers = await Promise.all(
        paths.map((path) => ask({ ask: 'change_impact', start: { path }, depth: 2 }, 1024))
      )
      return codePathSection(`What depends on the planned files ${NOTE}`, answers)
    }
    case 'dispatch-reviewer':
    case 'dispatch-integrator': {
      const folder = workspaceKind === 'folder'
      const commit = folder ? null : revisionBaseline(store, watcherId, action.revisionId)
      if (!folder && commit === null) {
        return codePathSection(`What changed ${NOTE}`, [limitation('no_baseline')])
      }
      const baseline = commit === null ? 'saved-index' : { commit }
      const since = commit === null ? '' : ` since commit ${commit}`
      return codePathSection(`What the source says changed${since} ${NOTE}`, [
        await ask({ ask: 'compare_behavior', baseline }, SUMMARY_BYTES)
      ])
    }
    // A worker that writes gets its task, and no opinion on it.
    default:
      return null
  }
}

/**
 * Adds cited evidence to the prompt of a dispatch whose objective asked for it. The dispatch goes on
 * unchanged when there is none or no room, and nothing else reads what this adds.
 */
export async function withFlowQueries(
  spec: string,
  action: DispatchAction,
  { contract, enrollment }: { contract: Contract; enrollment: Enrollment },
  store: PlanStore,
  plugins: () => Promise<AnalyzerPluginHost | null>
): Promise<string> {
  if (!contract.flowQueries) {
    return spec
  }
  try {
    const evidence = await evidenceFor(
      action,
      contract.workspaceKind,
      enrollment,
      store,
      await plugins()
    )
    const longer = evidence === null ? spec : `${spec}\n\n${evidence}`
    return (await isWorkerStartTaskSpecTooLarge(longer)) ? spec : longer
  } catch {
    return spec
  }
}
