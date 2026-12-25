import { deriveBudgetState } from '../../shared/fork-heimdall/budget'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import { OBJECTIVE_RUNTIME_DEPENDENCIES_VERSION } from '../../shared/fork-heimdall-objective/contract-types'
import {
  acceptsDependencyRequests,
  OBJECTIVE_DEPENDENCY_CHECKPOINT_MAX,
  OBJECTIVE_DEPENDENCY_PATHS_MAX,
  OBJECTIVE_DEPENDENCY_REQUESTS_MAX
} from '../../shared/fork-heimdall-objective/dependency-wait-types'
import type { ObjectiveNodeProjection } from '../../shared/fork-heimdall-objective/detail-types'
import type { DispatchNodeAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectivePlan } from '../../shared/fork-heimdall-objective/plan-schema'
import {
  boundHandoffSummary,
  createHandoff,
  resolveHandoffPolicy,
  type HandoffItem
} from '../../packages/plugin-sdk/handoff'
import { providerDispatchReport } from './dependency-provider-output'
import { objectiveResultDigest, type ObjectiveSnapshotBinding } from './execution-context'
import type { ObjectiveStore } from './objective-store'
import type { StoredDependencyWait } from './objective-store-dependency-waits'
import type { ObjectiveRolePromptInput } from './role-prompts'

type DependencyPrompt = Pick<ObjectiveRolePromptInput, 'dependencyRequests' | 'dependencyHandoff'>

function textItem(id: string, kind: string, label: string, text: string): HandoffItem {
  const digest = objectiveResultDigest(text)
  return {
    id,
    kind,
    label,
    audience: 'worker',
    required: true,
    digest,
    appliesTo: null,
    verifiedBy: null,
    source: null,
    grant: 'not-needed',
    held: { digest, text, reference: null, problem: null }
  }
}

function requestOffer(
  plan: ObjectivePlan,
  finished: ReadonlySet<string>,
  taskKey: string,
  requestsLeft: number
): NonNullable<DependencyPrompt['dependencyRequests']> {
  const request = {
    version: OBJECTIVE_RUNTIME_DEPENDENCIES_VERSION,
    provider: '<task key>',
    requires: {
      paths: ['<file it must provide>'],
      contract: '<optional: what the file must offer>'
    },
    reason: '<why this task cannot be finished without it>',
    checkpoint: '<what is done, what is left, what to do first>'
  }
  return {
    context: [
      'OTHER TASKS OF THIS PLAN:',
      ...plan
        .filter((task) => task.taskKey !== taskKey)
        .map(
          (task) =>
            `- ${task.taskKey} (${finished.has(task.taskKey) ? 'done' : 'not done'}): ${task.title}`
        )
    ].join('\n'),
    reportContract: [
      `If you find that this task cannot be finished before another task above is done, you may ask to wait for it. ${requestsLeft} of ${OBJECTIVE_DEPENDENCY_REQUESTS_MAX} requests are left.`,
      'Do everything first that does not need the other task and leave the files in a consistent state. Then write the normal report for the work so far, mark unfinished criteria "fail" or "unknown", and add one top-level key:',
      `"dependencyRequest":${JSON.stringify(request)}`,
      `Give 1 to ${OBJECTIVE_DEPENDENCY_PATHS_MAX} exact files and a checkpoint of at most ${OBJECTIVE_DEPENDENCY_CHECKPOINT_MAX} characters, without credentials. Send worker_done with --outcome succeeded and stop. Your edits are kept, and a new session continues them once the other task is applied.`,
      'Leave the key out when the task is finished. Do not wait or poll yourself.'
    ].join('\n')
  }
}

function resumeHandoff(args: {
  objectiveStore: ObjectiveStore
  binding: ObjectiveSnapshotBinding
  ledger: WatcherLedger
  wait: StoredDependencyWait
}): string {
  const { objectiveStore, ledger, wait } = args
  const { enrollment } = args.binding
  const provider = providerDispatchReport({ objectiveStore, ledger, wait })
  const { activeMs, turns } = deriveBudgetState(ledger, enrollment.budget)
  const files = wait.report.filesModified
  const handoff = createHandoff({
    id: objectiveResultDigest(wait.operationId),
    start: 'new-attempt',
    resolution: resolveHandoffPolicy({
      requested: 'handoff',
      session: 'none',
      host: {
        freshSession: true,
        continueSession: false,
        workspace: wait.isolated ? 'disposable' : 'shared',
        memory: 'unverified'
      }
    }),
    input: null,
    checkpoint: null,
    parentAttempt: wait.dispatchId,
    previousAttempts: [wait.dispatchId],
    items: [
      textItem(
        'goal',
        'goal',
        'Goal',
        `Finish task ${wait.taskKey}. It stopped earlier to wait for task ${wait.providerTaskKey}.`
      ),
      textItem(
        'edits',
        'constraint',
        'Earlier edits',
        files.length === 0
          ? 'The earlier attempt changed no files.'
          : `These files already hold the earlier attempt's edits: ${files.join(', ')}. Keep what is still right, and list every one that still differs in filesModified together with your own changes.`
      ),
      wait.reason === null
        ? textItem(
            'provider',
            'artifact',
            `Applied result of ${wait.providerTaskKey}`,
            [
              `Needed files, present in this workspace: ${wait.requiredPaths.join(', ')}`,
              ...(wait.request.requires.contract
                ? [`Expected of them, not checked by the host: ${wait.request.requires.contract}`]
                : []),
              ...(provider?.summary ? [`Its report says: ${provider.summary}`] : [])
            ].join('\n')
          )
        : textItem(
            'provider',
            'instruction',
            'Decision',
            `The user decided to continue without a verified result of task ${wait.providerTaskKey} (${wait.reason}). Check what is there before you rely on it.`
          ),
      textItem('notes', 'summary', 'Checkpoint', boundHandoffSummary(wait.request.checkpoint))
    ],
    authority: {
      permissions: [],
      approvals: [objectiveResultDigest(wait.rootEvidenceKey)],
      authors: [wait.dispatchId]
    },
    allowance: {
      attempts: { limit: enrollment.budget.turns, spent: turns },
      activeMs: { limit: enrollment.budget.wallClockActiveMs, spent: activeMs },
      costUsd: { limit: null, spent: null }
    },
    effects: []
  })
  if (handoff.status === 'paused') {
    throw new Error(`The suspended task cannot be handed over: ${handoff.reason}`)
  }
  return `RESUMED TASK:\n${handoff.text}`
}

/** Empty for an objective that did not opt in, so its prompts stay as they were. */
export function implementerDependencyPrompt(args: {
  objectiveStore: ObjectiveStore
  binding: ObjectiveSnapshotBinding
  ledger: WatcherLedger
  plan: ObjectivePlan
  nodes: readonly ObjectiveNodeProjection[]
  action: DispatchNodeAction
  continued: StoredDependencyWait | null
}): DependencyPrompt {
  const { objectiveStore, action, continued } = args
  const used =
    objectiveStore.dependencyWaits.latest(action.revisionId, action.taskKey)?.ordinal ?? 0
  const finished = new Set(
    args.nodes.flatMap(({ revisionId, dispatchId, taskKey }) =>
      revisionId === action.revisionId && dispatchId !== null ? [taskKey] : []
    )
  )
  return {
    ...(continued ? { dependencyHandoff: resumeHandoff({ ...args, wait: continued }) } : {}),
    ...(acceptsDependencyRequests(args.binding.contract) &&
    args.plan.length > 1 &&
    used < OBJECTIVE_DEPENDENCY_REQUESTS_MAX
      ? {
          dependencyRequests: requestOffer(
            args.plan,
            finished,
            action.taskKey,
            OBJECTIVE_DEPENDENCY_REQUESTS_MAX - used
          )
        }
      : {})
  }
}
