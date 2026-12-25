import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeAttemptFingerprint } from '../../shared/fork-heimdall/attempt-fingerprint'
import { gateAction } from '../../shared/fork-heimdall/gate'
import type {
  DispatchWorkerRequest,
  SubmissionPreflightResult
} from '../../shared/fork-heimdall/kind-contract'
import type { Intervention } from '../../shared/fork-heimdall/owner/intervention'
import type { Deviation } from '../../shared/fork-heimdall/owner/deviation'
import type { AttemptEntry, LedgerEntry } from '../../shared/fork-heimdall/ledger-types'
import { requireLiveSnapshot } from '../../shared/fork-heimdall/snapshot'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import type {
  RequirementEdit,
  RequirementMappingReport
} from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  RequirementResultsReportSchema,
  type RequirementResult
} from '../../shared/fork-heimdall-objective/requirement-verification'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { contract, enrollment, TEST_LEASE } from './action-executor-test-fixtures'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { createObjectiveKind } from './kind'
import { objectiveActionForIntervention } from './owner-adapter-actions'
import { ObjectiveDatabase } from './objective-database'
import { git, createLandingRepositoryFixture } from './objective-git-test-fixtures'
import { ObjectiveStore } from './objective-store'
import type { OwnershipProvider } from './ownership-lookup'
import { issueObjectiveReportPath } from './report-ingestion'
import { createRuntimeWorkspace } from './runtime-workspace-test-fixtures'

const WATCHER_ID = 'watcher-1'
const MAX_STEPS = 60

type DispatchAction = Extract<ObjectiveAction, { kind: `dispatch-${string}` }>
const isDispatchAction = (action: object): action is DispatchAction =>
  'evidenceKey' in action && 'kind' in action && String(action.kind).startsWith('dispatch-')
/** May change the workspace first, as a real worker would. */
export type WorkerAnswer = (action: DispatchAction, prompt: string) => unknown

export type RequirementTrackingHostOptions = {
  /** `git-worktrees` can also give each task its own worktree, for a cap above 1. */
  workspace: 'folder' | 'git' | 'git-worktrees'
  contract: Partial<ObjectiveEnrollmentPayload>
  answer: WorkerAnswer
  /** Fills the workspace before the objective first reads it. */
  prepare?: (target: ObjectiveWorkspaceTarget, storage: string) => Promise<void>
  ownershipProvider?: OwnershipProvider
  temporaryDirectories: string[]
  /** Runs between the gate and the executor, where the workspace can still move. */
  beforeExecute?: (action: ObjectiveAction) => Promise<void>
  capabilities?: WatcherEnrollment['capabilities']
  owner?: WatcherEnrollment['owner']
}

function reportedFiles(report: unknown): unknown {
  return typeof report === 'object' && report !== null && 'filesModified' in report
    ? report.filesModified
    : []
}

async function createWorkspace(
  options: RequirementTrackingHostOptions
): Promise<{ target: ObjectiveWorkspaceTarget; storage: string }> {
  const storage = await mkdtemp(join(tmpdir(), 'quirky-requirements-storage-'))
  options.temporaryDirectories.push(storage)
  if (options.workspace === 'folder') {
    const workspacePath = await mkdtemp(join(tmpdir(), 'quirky-requirements-folder-'))
    options.temporaryDirectories.push(workspacePath)
    await mkdir(join(workspacePath, 'src'))
    await writeFile(join(workspacePath, 'src', 'export.ts'), 'export {}\n')
    return { target: { kind: 'folder', executionHostId: 'local', workspacePath }, storage }
  }
  const { target, root } = await createLandingRepositoryFixture(options.temporaryDirectories, {
    tempPrefix: 'quirky-requirements-git-',
    userName: 'Objective Integration',
    userEmail: 'objective@example.test'
  })
  await git(root, ['checkout', '-b', 'feature/export'])
  return { target, storage }
}

/**
 * Runs the real objective kind, gate, executor and database against real report files. Only the
 * worker is played by the test, and only an explicit `approve()` stands for the user's decision.
 */
export async function createRequirementTrackingHost(options: RequirementTrackingHostOptions) {
  const isolated =
    options.workspace === 'git-worktrees'
      ? await createRuntimeWorkspace({ ...options, workspace: 'git' })
      : null
  const { target, storage } = isolated
    ? { target: isolated.enrolled, storage: isolated.storage }
    : await createWorkspace(options)
  let workerTarget = target
  await options.prepare?.(target, storage)
  const entries: LedgerEntry[] = []
  const submissions: SubmissionPreflightResult[] = []
  const dispatched: { action: DispatchAction; prompt: string }[] = []
  let clock = 1_000
  let capabilities = options.capabilities
  let enabled = true
  let budget = { wallClockActiveMs: 600_000, turns: 100 }
  let payload: ObjectiveEnrollmentPayload = {
    ...contract,
    workspaceKind: target.kind,
    ...options.contract
  }
  const worktreeId = target.kind === 'git' ? `repo::${target.workspacePath}` : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of QuirkyRuntimeService; an in-place run only resolves its workspace.
  const inPlaceRuntime = {
    resolveRuntimeGitTarget: async () => (target.kind === 'git' ? target.gitTarget : null),
    resolveRuntimeFileTarget: async () => ({
      executionHostId: 'local',
      worktree: { path: target.workspacePath, repoId: 'repo' }
    })
  } as unknown as QuirkyRuntimeService
  const runtime = isolated?.runtime ?? inPlaceRuntime
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of Store; role launch only reads agent settings.
  const store = {
    getSettings: () => ({ defaultTuiAgent: 'claude', disabledTuiAgents: [] })
  } as unknown as Store

  const open = () => {
    const database = new ObjectiveDatabase(storage)
    const objectiveStore = new ObjectiveStore(database, () => clock)
    return {
      database,
      objectiveStore,
      kind: createObjectiveKind({
        runtime,
        store,
        objectiveStore,
        ...(options.ownershipProvider ? { ownershipProvider: options.ownershipProvider } : {})
      })
    }
  }
  let host = open()
  const watcher = (): WatcherEnrollment => ({
    ...enrollment,
    watcherId: WATCHER_ID,
    repoId: 'repo',
    worktreeId,
    workspacePath: target.workspacePath,
    enabled,
    budget,
    capabilities: { ...enrollment.capabilities, ...capabilities },
    ...(options.owner ? { owner: options.owner } : {}),
    kindPayload: payload
  })
  const stamp = () => {
    clock += 1_000
    return {
      eventId: `event-${entries.length + 1}`,
      watcherId: WATCHER_ID,
      atMs: clock,
      origin: 'owner' as const,
      class: 'fact' as const
    }
  }

  async function finishWorker(
    action: DispatchAction,
    attempt: AttemptEntry,
    dispatchId: string,
    prompt: string
  ) {
    const reportPath = await issueObjectiveReportPath(workerTarget, attempt.fingerprint)
    const report = await options.answer(action, prompt)
    const filesModified = action.kind === 'dispatch-node' ? reportedFiles(report) : []
    await writeFile(reportPath, JSON.stringify(report))
    const submission = await host.kind.submission?.preflightWorkerReport(
      { dispatchId, payload: { reportPath, filesModified } },
      {
        enrollment: watcher(),
        snapshot: null,
        ledger: { watcherId: WATCHER_ID, entries: [...entries] }
      }
    )
    if (submission) {
      submissions.push(submission)
    }
    entries.push({
      ...stamp(),
      kind: 'evidence',
      evidenceKind: 'orchestration-mailbox',
      payload: {
        type: 'worker_done',
        payload: {
          dispatchId,
          taskId: `task-${dispatchId}`,
          outcome: 'succeeded',
          reportPath,
          filesModified
        }
      }
    })
    const snapshot = await host.kind.read(watcher(), { fresh: true })
    const resolution = await host.kind.resolveOutcome(
      attempt,
      requireLiveSnapshot(snapshot),
      { watcherId: WATCHER_ID, entries: [...entries] },
      TEST_LEASE
    )
    if (resolution.effect !== 'landed') {
      throw new Error(`${action.kind} was refused: ${JSON.stringify(resolution)}`)
    }
  }

  /** One tick: read, decide, gate, execute. An owner's answer takes the place of the decision. */
  async function tick(answer?: Intervention): Promise<{
    action: ObjectiveAction | null
    held?: string
    deviation?: Deviation
    outcome?: { effect: string; reason?: string }
  }> {
    const ledger = { watcherId: WATCHER_ID, entries: [...entries] }
    await host.kind.concurrency?.cleanupWorkspaces?.(ledger, {
      enrollment: watcher(),
      lease: TEST_LEASE,
      workerReleaseConfirmed: () => true
    })
    const snapshot = await host.kind.read(watcher(), { fresh: true })
    const decision = answer
      ? { action: objectiveActionForIntervention(answer, requireLiveSnapshot(snapshot), ledger) }
      : host.kind.decide(snapshot, ledger)
    if ('deviation' in decision) {
      return { action: null, held: 'deviation', deviation: decision.deviation }
    }
    const action = decision.action
    if (!action) {
      return { action: null, held: decision.reason }
    }
    const preflight = await host.kind.preflight?.(action, snapshot, ledger, {
      enrollment: watcher()
    })
    const verdict = gateAction(action, snapshot, watcher(), ledger, preflight)
    if (verdict.verdict !== 'allow') {
      return { action, held: verdict.reason }
    }
    const attemptId = `attempt-${entries.length + 1}`
    const dispatchId = `dispatch-${entries.length + 1}`
    let request: DispatchWorkerRequest | null = null
    await options.beforeExecute?.(action)
    const outcome = await host.kind.execute(action, {
      snapshot,
      ledger,
      lease: TEST_LEASE,
      dispatchWorker: async (input) => {
        request = input
        workerTarget =
          isolated && input.workspaceId ? isolated.targetFor(input.workspaceId) : target
        return { status: 'dispatched', dispatchId }
      }
    })
    const spec = request ? JSON.stringify(request) : ''
    const attempt: AttemptEntry = {
      ...stamp(),
      kind: 'attempt',
      attemptId,
      fingerprint: makeAttemptFingerprint(action.contentIdentity, action.kind, action.evidenceKey),
      action,
      state: 'settled',
      effect: outcome.effect,
      ...('reason' in outcome && outcome.reason ? { reason: outcome.reason } : {}),
      ...(outcome.result === undefined ? {} : { result: outcome.result }),
      ...(request ? { dispatchId, dispatch: { spec: 'role prompt', dispatchKind: 'child' } } : {})
    }
    entries.push(attempt)
    if (request && isDispatchAction(action)) {
      dispatched.push({ action, prompt: spec })
      await finishWorker(action, attempt, dispatchId, spec)
    }
    return { action, outcome }
  }

  return {
    target,
    /** Where the worker that answers now was started. */
    get workerTarget() {
      return workerTarget
    },
    runtime,
    watcher,
    entries,
    dispatched,
    /** What each worker was told when it handed its report in; the run continues either way. */
    submissions,
    watcherId: WATCHER_ID,
    get objectiveStore() {
      return host.objectiveStore
    },
    get kind() {
      return host.kind
    },
    enrollment: watcher,
    get contract() {
      return payload
    },
    detail: () =>
      host.objectiveStore.detail(WATCHER_ID, payload, { watcherId: WATCHER_ID, entries }),
    setContract(change: Partial<ObjectiveEnrollmentPayload>) {
      payload = { ...payload, ...change }
    },
    read: () => host.kind.read(watcher(), { fresh: true }),
    tick,
    /** Ticks until the run is held, and returns the hold. */
    async run() {
      for (let step = 0; step < MAX_STEPS; step += 1) {
        const result = await tick()
        if (result.held !== undefined) {
          return result
        }
        if (result.outcome?.effect === 'not-landed') {
          return { ...result, held: `not-landed:${result.outcome.reason}` }
        }
      }
      throw new Error('The objective did not settle')
    },
    setCapabilities(change: WatcherEnrollment['capabilities']) {
      capabilities = { ...capabilities, ...change }
    },
    setEnabled(value: boolean) {
      enabled = value
    },
    setTurnBudget(turns: number) {
      budget = { ...budget, turns }
    },
    /** The user's `heimdall approve` for exactly the action that is waiting. */
    approve(action: ObjectiveAction | null, decision: 'approved' | 'rejected' = 'approved') {
      if (!action) {
        throw new Error('Nothing is waiting for approval')
      }
      entries.push({
        ...stamp(),
        kind: 'approval',
        scope: {
          actionKind: action.kind,
          contentIdentity: action.contentIdentity,
          evidenceKey: action.evidenceKey
        },
        decision,
        foldCount: 1
      })
    },
    /** Approves one change of the scope without a tick, as an approval that lands while others read. */
    rescope(edit: RequirementEdit) {
      const { requirements } = host.objectiveStore
      const baseRevision = requirements.approved(WATCHER_ID)?.revision ?? 0
      requirements.request(WATCHER_ID, payload, {
        kind: 'edit',
        version: 1,
        baseRevision,
        reason: 'The scope changed.',
        edits: [edit]
      })
      const pending = requirements.state(WATCHER_ID, payload)?.pending
      const approved =
        pending &&
        requirements.approve({
          watcherId: WATCHER_ID,
          projectId: 'repo',
          contract: payload,
          proposalId: pending.proposalId,
          baseRevision,
          digest: pending.digest,
          approvalEventId: `rescope-${baseRevision}`,
          approvedAtMs: clock
        })
      if (!approved?.ok) {
        throw new Error('The change was not approved')
      }
    },
    advance(ms: number) {
      clock += ms
    },
    restart() {
      host.database.close()
      host = open()
    },
    close: () => host.database.close()
  }
}

export function planTask(
  taskKey: string,
  overrides: Partial<ObjectivePlanTask> = {}
): ObjectivePlanTask {
  return {
    taskKey,
    title: `Task ${taskKey}`,
    spec: `Implement ${taskKey}`,
    deps: [],
    criteria: [{ body: `${taskKey} works`, shellCheckable: false, checkCommand: null }],
    declaresDependencyChange: false,
    territory: ['src/**'],
    ...overrides
  }
}

export function requirementMapping(
  approvedRevision: number,
  tasks: Record<string, string[]>
): RequirementMappingReport {
  return {
    version: 1,
    approvedRevision,
    mappings: Object.entries(tasks).map(([taskKey, requirementIds]) => ({
      taskKey,
      requirementIds
    }))
  }
}

/** The requirement IDs a reviewer's prompt asks about, or null when it asks about none. */
export function askedRequirements(prompt: string): { revision: number; ids: string[] } | null {
  const asked = /REQUIREMENTS TO VERIFY JSON \(revision (\d+)\):\\n(\[.*?\])\\n/u.exec(prompt)
  return asked
    ? {
        revision: Number(asked[1]),
        ids: [...asked[2].matchAll(/\\"id\\":\\"(R\d+)\\"/gu)].map(([, id]) => id)
      }
    : null
}

/** Answers every requirement the prompt asks about; `judge` returns what differs from a plain pass. */
export function requirementResults(
  prompt: string,
  judge: (id: string) => Partial<RequirementResult> = () => ({})
): { requirementResults?: unknown } {
  const asked = askedRequirements(prompt)
  return asked
    ? {
        requirementResults: RequirementResultsReportSchema.parse({
          version: 1,
          approvedRevision: asked.revision,
          results: asked.ids.map((id) => ({
            id,
            verdict: 'met',
            reason: `Ran the scenario for ${id}.`,
            evidence: [{ kind: 'command', ref: `verify ${id}` }],
            ...judge(id)
          }))
        })
      }
    : {}
}
