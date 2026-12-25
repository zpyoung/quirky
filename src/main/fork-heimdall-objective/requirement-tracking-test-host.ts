import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeAttemptFingerprint } from '../../shared/fork-heimdall/attempt-fingerprint'
import { gateAction } from '../../shared/fork-heimdall/gate'
import type {
  DispatchWorkerRequest,
  SubmissionPreflightResult
} from '../../shared/fork-heimdall/kind-contract'
import type { LedgerEntry } from '../../shared/fork-heimdall/ledger-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import {
  ImplementerReportSchema,
  type ObjectivePlanTask
} from '../../shared/fork-heimdall-objective/plan-schema'
import type { RequirementMappingReport } from '../../shared/fork-heimdall-objective/requirement-contract'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { contract, enrollment, TEST_LEASE } from './action-executor-test-fixtures'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { createObjectiveKind } from './kind'
import { ObjectiveDatabase } from './objective-database'
import { git, createLandingRepositoryFixture } from './objective-git-test-fixtures'
import { ObjectiveStore } from './objective-store'
import type { OwnershipProvider } from './ownership-lookup'
import { issueObjectiveReportPath } from './report-ingestion'

const WATCHER_ID = 'watcher-1'
const MAX_STEPS = 60

type DispatchAction = Extract<ObjectiveAction, { kind: `dispatch-${string}` }>
export type WorkerAnswer = (action: DispatchAction, prompt: string) => unknown

export type RequirementTrackingHostOptions = {
  workspace: 'folder' | 'git'
  contract: Partial<ObjectiveEnrollmentPayload>
  answer: WorkerAnswer
  /** Fills the workspace before the objective first reads it. */
  prepare?: (target: ObjectiveWorkspaceTarget, storage: string) => Promise<void>
  ownershipProvider?: OwnershipProvider
  temporaryDirectories: string[]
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
  const { target, storage } = await createWorkspace(options)
  await options.prepare?.(target, storage)
  const entries: LedgerEntry[] = []
  const submissions: SubmissionPreflightResult[] = []
  const dispatched: { action: DispatchAction; prompt: string }[] = []
  let clock = 1_000
  let payload: ObjectiveEnrollmentPayload = {
    ...contract,
    workspaceKind: target.kind,
    ...options.contract
  }
  const worktreeId = target.kind === 'git' ? `repo::${target.workspacePath}` : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of QuirkyRuntimeService; an in-place run only resolves its workspace.
  const runtime = {
    resolveRuntimeGitTarget: async () => (target.kind === 'git' ? target.gitTarget : null),
    resolveRuntimeFileTarget: async () => ({
      executionHostId: 'local',
      worktree: { path: target.workspacePath, repoId: 'repo' }
    })
  } as unknown as QuirkyRuntimeService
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
    budget: { wallClockActiveMs: 600_000, turns: 100 },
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

  async function finishWorker(action: DispatchAction, dispatchId: string, prompt: string) {
    const fingerprint = makeAttemptFingerprint(
      action.contentIdentity,
      action.kind,
      action.evidenceKey
    )
    const reportPath = await issueObjectiveReportPath(target, fingerprint)
    const report = options.answer(action, prompt)
    await writeFile(reportPath, JSON.stringify(report))
    const filesModified = ImplementerReportSchema.safeParse(report).data?.filesModified ?? []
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
  }

  /** One tick: read, decide, gate, execute. Returns what stopped it, or the action it ran. */
  async function tick(): Promise<{
    action: ObjectiveAction | null
    held?: string
    outcome?: { effect: string; reason?: string }
  }> {
    const ledger = { watcherId: WATCHER_ID, entries: [...entries] }
    const snapshot = await host.kind.read(watcher(), { fresh: true })
    const decision = host.kind.decide(snapshot, ledger)
    const action = decision.action
    if (!action) {
      return { action: null, held: 'reason' in decision ? decision.reason : 'deviation' }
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
    const outcome = await host.kind.execute(action, {
      snapshot,
      ledger,
      lease: TEST_LEASE,
      dispatchWorker: async (input) => {
        request = input
        return { status: 'dispatched', dispatchId }
      }
    })
    const spec = request ? JSON.stringify(request) : ''
    entries.push({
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
    })
    if (request && 'evidenceKey' in action && action.kind.startsWith('dispatch-')) {
      const dispatch = action as DispatchAction
      dispatched.push({ action: dispatch, prompt: spec })
      await finishWorker(dispatch, dispatchId, spec)
    }
    return { action, outcome }
  }

  return {
    target,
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
    /** The user's `heimdall approve` for exactly the action that is waiting. */
    approve(action: ObjectiveAction | null) {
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
        decision: 'approved',
        foldCount: 1
      })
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
