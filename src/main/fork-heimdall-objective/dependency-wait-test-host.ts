import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { makeAttemptFingerprint } from '../../shared/fork-heimdall/attempt-fingerprint'
import { deriveBudgetState } from '../../shared/fork-heimdall/budget'
import { WORKER_EXITED_WITHOUT_COMPLETION } from '../../shared/fork-heimdall/effect-certainty'
import { gateAction } from '../../shared/fork-heimdall/gate'
import type { DispatchWorkerRequest, LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import { getInFlightAttempts, getLatestAttempts } from '../../shared/fork-heimdall/ledger-queries'
import type { AttemptEntry, LedgerEntry } from '../../shared/fork-heimdall/ledger-types'
import type { Intervention } from '../../shared/fork-heimdall/owner/intervention'
import { requireLiveSnapshot } from '../../shared/fork-heimdall/snapshot'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import {
  ObjectiveActionSchema,
  type ObjectiveAction
} from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import type { Store } from '../persistence'
import { workerReleaseConfirmed } from '../fork-heimdall/runner-worker-release'
import { contract, enrollment } from './action-executor-test-fixtures'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { createObjectiveKind } from './kind'
import { ObjectiveDatabase } from './objective-database'
import { gitText } from './objective-git-test-fixtures'
import { ObjectiveStore } from './objective-store'
import { objectiveActionForIntervention } from './owner-adapter-actions'
import { issueObjectiveReportPath } from './report-ingestion'
import { createRuntimeWorkspace } from './runtime-workspace-test-fixtures'

const WATCHER_ID = 'watcher-1'
const MAX_STEPS = 40
const DISPATCH_INTENT = { dispatchKind: 'child' as const }

type DispatchNodeAction = Extract<ObjectiveAction, { kind: 'dispatch-node' }>

export type RunningWorker = {
  taskKey: string
  dispatchId: string
  action: DispatchNodeAction
  prompt: string
  target: ObjectiveWorkspaceTarget
  attempt: AttemptEntry
}

export type WorkerFinish = {
  /** Files the worker writes now, by workspace path. */
  files?: Record<string, string>
  /** What it reports; defaults to the files above. */
  filesModified?: string[]
  dependencyRequest?: unknown
}

export type TickResult = {
  action: ObjectiveAction | null
  held?: string
  outcome?: { effect: string; reason?: string }
}

export function dependencyRequest(
  provider: string,
  paths: string[],
  overrides: Record<string, unknown> = {}
) {
  return {
    version: 1,
    provider,
    requires: { paths },
    reason: `Needs the result of ${provider}`,
    checkpoint: 'The first half is done.',
    ...overrides
  }
}

/**
 * Runs the real objective kind, gate, executor, merge train and database on a real repository, with
 * the kernel's own order of steps per tick. The test plays the workers, which run until `finish`.
 */
export async function createDependencyWaitHost(options: {
  workspace: 'folder' | 'git'
  plan: ObjectivePlanTask[]
  temporaryDirectories: string[]
  contract?: Partial<ObjectiveEnrollmentPayload>
  capabilities?: WatcherEnrollment['capabilities']
}) {
  const { storage, enrolled, root, worktreeId, worktrees, targetFor, runtime } =
    await createRuntimeWorkspace(options)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of Store; role launch only reads agent settings.
  const store = {
    getSettings: () => ({ defaultTuiAgent: 'claude', disabledTuiAgents: [] })
  } as unknown as Store

  let clock = 1_000
  let turns = 100
  let leaseHeld = true
  const entries: LedgerEntry[] = []
  const running = new Map<string, RunningWorker>()
  const dispatched: RunningWorker[] = []
  const unreleasable = new Set<string>()
  const lease: LeaseGuard = {
    epoch: 1,
    holder: 'test-holder',
    assertHeld: async () => {
      if (!leaseHeld) {
        throw new Error('lease-lost')
      }
    },
    renewLoop: () => ({ dispose: () => undefined })
  }
  const payload: ObjectiveEnrollmentPayload = {
    ...contract,
    workspaceKind: enrolled.kind,
    maxConcurrency: options.workspace === 'git' ? 2 : 1,
    // one session per task: the double cannot prove that a lane's session is alive
    lanesEnabled: false,
    runtimeDependencies: { version: 1 },
    ...options.contract
  }
  const watcher = (): WatcherEnrollment => ({
    ...enrollment,
    watcherId: WATCHER_ID,
    repoId: 'repo',
    worktreeId,
    workspacePath: root,
    budget: { wallClockActiveMs: 600_000, turns },
    capabilities: { ...enrollment.capabilities, ...options.capabilities },
    kindPayload: payload
  })
  const open = () => {
    const database = new ObjectiveDatabase(storage)
    const objectiveStore = new ObjectiveStore(database, () => clock)
    return {
      database,
      objectiveStore,
      kind: createObjectiveKind({ runtime, store, objectiveStore })
    }
  }
  let host = open()
  const ledger = () => ({ watcherId: WATCHER_ID, entries: [...entries] })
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

  const plan = host.objectiveStore.ingestPlan({
    watcherId: WATCHER_ID,
    revisionNumber: 1,
    dispatchId: 'planner-1',
    report: { plan: options.plan },
    digest: 'plan-digest',
    createdAtMs: 100
  })
  host.objectiveStore.activatePlan({
    watcherId: WATCHER_ID,
    revisionId: plan.revisionId,
    digest: plan.digest,
    approvedAtMs: 200
  })

  /** What a restarted kernel does with work it had started and never recorded the end of. */
  async function recoverAttempts(): Promise<void> {
    for (const attempt of getInFlightAttempts(ledger())) {
      if (attempt.state !== 'attempted') {
        continue
      }
      if (attempt.dispatch) {
        // orchestration never received the request, so no worker was started
        const reason = 'dispatch-receipt-absent'
        entries.push({ ...attempt, ...stamp(), state: 'settled', effect: 'not-landed', reason })
        continue
      }
      const { effect } = await host.kind.resolveOutcome(
        attempt,
        requireLiveSnapshot(await host.kind.read(watcher(), { fresh: true })),
        ledger(),
        lease
      )
      entries.push({ ...attempt, ...stamp(), state: 'settled', effect, reason: 'recovered' })
    }
  }

  async function settleWorkspaces(): Promise<void> {
    for (const attempt of getLatestAttempts(ledger())) {
      const { dispatchId } = attempt
      if (
        attempt.state === 'settled' &&
        dispatchId &&
        !unreleasable.has(dispatchId) &&
        !workerReleaseConfirmed(ledger(), dispatchId) &&
        !host.kind.concurrency?.retainWorker(attempt, ledger())
      ) {
        entries.push({
          ...stamp(),
          kind: 'evidence',
          evidenceKind: 'worker-terminal-released',
          payload: { dispatchId, state: 'released' }
        })
      }
    }
    const context = {
      enrollment: watcher(),
      lease,
      workerReleaseConfirmed: (dispatchId: string) => workerReleaseConfirmed(ledger(), dispatchId)
    }
    await host.kind.concurrency?.cleanupWorkspaces?.(ledger(), context)
    await host.kind.concurrency?.reconcile?.(
      await host.kind.read(watcher(), { fresh: true }),
      ledger(),
      { ...context, stopWorker: async () => ({ status: 'applied', appliedAtMs: clock }) }
    )
  }

  /** `crash` loses everything the kernel would have written after the action took effect. */
  async function tick(
    input: { answer?: Intervention; crash?: boolean; beforeExecute?: () => void } = {}
  ): Promise<TickResult> {
    await recoverAttempts()
    await settleWorkspaces()
    const snapshot = await host.kind.read(watcher(), { fresh: true })
    const decision = input.answer
      ? {
          action: objectiveActionForIntervention(
            input.answer,
            requireLiveSnapshot(snapshot),
            ledger()
          )
        }
      : host.kind.decide(snapshot, ledger())
    if ('deviation' in decision) {
      return { action: null, held: `deviation:${decision.deviation?.kind}` }
    }
    const { action } = decision
    if (!action) {
      return { action: null, held: decision.reason }
    }
    const active = getInFlightAttempts(ledger()).map((attempt) =>
      ObjectiveActionSchema.parse(attempt.action)
    )
    const concurrent =
      host.kind.concurrency?.canRunAlongside(action, active, snapshot, ledger()) ?? false
    const fingerprint = makeAttemptFingerprint(
      action.contentIdentity,
      action.kind,
      action.evidenceKey
    )
    // the kernel's rule: work that may run alongside is not held by what is already in flight
    const gateLedger = {
      watcherId: WATCHER_ID,
      entries: entries.filter(
        (entry) => !concurrent || entry.kind !== 'attempt' || entry.fingerprint === fingerprint
      )
    }
    const preflight = await host.kind.preflight?.(action, snapshot, ledger(), {
      enrollment: watcher()
    })
    const { budget } = watcher()
    const drains =
      deriveBudgetState(ledger(), budget).exhausted !== null &&
      host.kind.concurrency?.canRunWhenBudgetExhausted(action, snapshot, ledger())
    const verdict = gateAction(
      action,
      snapshot,
      { ...watcher(), budget: drains ? { wallClockActiveMs: null, turns: null } : budget },
      gateLedger,
      preflight
    )
    if (verdict.verdict !== 'allow') {
      return { action, held: verdict.reason }
    }
    const attempt: AttemptEntry = {
      ...stamp(),
      kind: 'attempt',
      attemptId: `attempt-${entries.length + 1}`,
      fingerprint,
      action,
      state: 'attempted'
    }
    entries.push(attempt)
    input.beforeExecute?.()
    const dispatchId = `dispatch-${entries.length}`
    const started: DispatchWorkerRequest[] = []
    const cutOff = Promise.withResolvers<null>()
    const execution = host.kind.execute(action, {
      snapshot,
      ledger: ledger(),
      lease,
      dispatchWorker: async (request) => {
        if (input.crash) {
          entries.push({ ...attempt, ...stamp(), dispatch: DISPATCH_INTENT })
          cutOff.resolve(null)
          return new Promise(() => undefined)
        }
        started.push(request)
        return { status: 'dispatched', dispatchId, terminalHandle: `terminal-${dispatchId}` }
      }
    })
    const outcome = await Promise.race([execution, cutOff.promise])
    if (input.crash || outcome === null) {
      return { action }
    }
    const worker = started[0]
    entries.push({
      ...attempt,
      ...stamp(),
      state: worker ? 'running' : 'settled',
      ...(worker ? { dispatchId, dispatch: DISPATCH_INTENT } : { effect: outcome.effect }),
      ...('reason' in outcome && outcome.reason ? { reason: outcome.reason } : {}),
      ...('failureClass' in outcome && outcome.failureClass
        ? { failureClass: outcome.failureClass }
        : {}),
      ...(outcome.result === undefined ? {} : { result: outcome.result })
    })
    if (worker && action.kind === 'dispatch-node') {
      const live: RunningWorker = {
        taskKey: action.taskKey,
        dispatchId,
        action,
        prompt: worker.spec,
        target: worker.workspaceId ? targetFor(worker.workspaceId) : enrolled,
        attempt: { ...attempt, dispatchId, dispatch: DISPATCH_INTENT, result: outcome.result }
      }
      running.set(action.taskKey, live)
      dispatched.push(live)
      entries.push({
        ...stamp(),
        kind: 'turn',
        dispatchKind: 'child',
        attemptId: attempt.attemptId,
        dispatchId
      })
    }
    return { action, outcome }
  }

  function requireWorker(taskKey: string): RunningWorker {
    const worker = running.get(taskKey)
    if (!worker) {
      throw new Error(`No worker is running for ${taskKey}`)
    }
    return worker
  }

  return {
    root,
    payload,
    entries,
    dispatched,
    worktrees,
    revisionId: plan.revisionId,
    tick,
    recover: recoverAttempts,
    ledger,
    watcher,
    runtime,
    lease,
    get objectiveStore() {
      return host.objectiveStore
    },
    get kind() {
      return host.kind
    },
    read: () => host.kind.read(watcher(), { fresh: true }),
    waits: () => host.objectiveStore.dependencyWaits.project(WATCHER_ID),
    worker: requireWorker,
    runningTasks: () => [...running.keys()].sort(),
    dispatchesOf: (taskKey: string) => dispatched.filter((worker) => worker.taskKey === taskKey),
    enrolledFile: (path: string) => gitText(root, ['show', `HEAD:${path}`]),
    /** Ticks until the run waits for a worker or a person. */
    async run(): Promise<TickResult> {
      for (let step = 0; step < MAX_STEPS; step += 1) {
        const result = await tick()
        if (result.held !== undefined) {
          return result
        }
      }
      throw new Error('The objective did not settle')
    },
    async write(taskKey: string, files: Record<string, string>) {
      const { target } = requireWorker(taskKey)
      for (const [path, contents] of Object.entries(files)) {
        await mkdir(dirname(join(target.workspacePath, path)), { recursive: true })
        await writeFile(join(target.workspacePath, path), contents)
      }
    },
    /** Hands a report in the way a worker does; a refusal leaves the worker running. */
    async finish(taskKey: string, input: WorkerFinish = {}): Promise<string | null> {
      const worker = requireWorker(taskKey)
      await this.write(taskKey, input.files ?? {})
      const filesModified = input.filesModified ?? Object.keys(input.files ?? {})
      const reportPath = await issueObjectiveReportPath(worker.target, worker.attempt.fingerprint)
      const task = options.plan.find((candidate) => candidate.taskKey === taskKey)
      const report = {
        taskKey,
        summary: `Worked on ${taskKey}`,
        filesModified,
        criteriaSelfAssessment: (task?.criteria ?? []).map((_, criterionIndex) => ({
          criterionIndex,
          result: input.dependencyRequest === undefined ? 'pass' : 'unknown',
          note: 'Checked'
        })),
        ...(input.dependencyRequest === undefined
          ? {}
          : { dependencyRequest: input.dependencyRequest })
      }
      await writeFile(reportPath, JSON.stringify(report))
      const submission = await host.kind.submission?.preflightWorkerReport(
        { dispatchId: worker.dispatchId, payload: { reportPath, filesModified } },
        { enrollment: watcher(), snapshot: null, ledger: ledger() }
      )
      if (submission && submission.status === 'rejected') {
        return submission.reason
      }
      entries.push({
        ...stamp(),
        kind: 'evidence',
        evidenceKind: 'orchestration-mailbox',
        payload: {
          type: 'worker_done',
          payload: {
            dispatchId: worker.dispatchId,
            taskId: `task-${worker.dispatchId}`,
            outcome: 'succeeded',
            reportPath,
            filesModified
          }
        }
      })
      const resolution = await host.kind.resolveOutcome(
        worker.attempt,
        requireLiveSnapshot(await host.kind.read(watcher(), { fresh: true })),
        ledger(),
        lease
      )
      if (resolution.effect !== 'landed') {
        throw new Error(`${taskKey} was refused: ${JSON.stringify(resolution)}`)
      }
      entries.push({ ...worker.attempt, ...stamp(), state: 'settled', effect: 'landed' })
      running.delete(taskKey)
      return null
    },
    /** The worker's session ends without a report. */
    async fail(taskKey: string) {
      const { attempt } = requireWorker(taskKey)
      const { effect, failureClass } = await host.kind.resolveOutcome(
        { ...attempt, reason: WORKER_EXITED_WITHOUT_COMPLETION },
        requireLiveSnapshot(await host.kind.read(watcher(), { fresh: true })),
        ledger(),
        lease
      )
      entries.push({
        ...attempt,
        ...stamp(),
        state: 'settled',
        effect,
        ...(failureClass ? { failureClass } : {})
      })
      running.delete(taskKey)
    },
    /** Keeps a finished worker's terminal open, as a failed release does. */
    holdRelease(dispatchId: string, held: boolean) {
      if (held) {
        unreleasable.add(dispatchId)
      } else {
        unreleasable.delete(dispatchId)
      }
    },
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
    setLeaseHeld(held: boolean) {
      leaseHeld = held
    },
    setTurnBudget(value: number) {
      turns = value
    },
    restart() {
      host.database.close()
      host = open()
    },
    close: () => host.database.close()
  }
}
