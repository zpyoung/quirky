import type { DatabaseSync } from 'node:sqlite'
import type { IssueWorkflowSettings } from './workflow-params'
import { IssuesError } from '../issues-error'
import type { IssueActor } from '../issue-types'
import type {
  ContinuingWork,
  WorkflowDryRun,
  WorkflowHostSettings,
  WorkflowRunPreview,
  WorkflowRunDetail,
  WorkflowRunState,
  WorkflowRunSummary
} from './workflow-run-types'
import type { WorkflowDefinition } from './workflow-types'
import type { WorkflowValidationContext } from './workflow-validation'
import type { IssueStore } from '../issue-store'
import { readProject } from '../issues-projects'
import type { IssuesService } from '../issues-service'
import { readNumber, readText } from '../issues-row-mapping'
import { probeGuards } from './workflow-branch-guard'
import { pollActiveSteps, type CompletionFilter } from './workflow-completion'
import { replayChangeLog } from './workflow-change-log-replay'
import type { DetectionDeps } from './workflow-detection'
import { liveWorkflows, readDefinition, readWorkflowBySlug } from './workflow-definitions'
import { dryRunWorkflow, parseDraftDefinition } from './workflow-dry-run'
import { WorkflowFileStore } from './workflow-file-store'
import {
  META_PAUSED,
  errorText,
  hostMaxActive,
  type EngineContext
} from './workflow-engine-context'
import type { WorkflowRuntimePorts } from './workflow-launch-ports'
import { reconcileSteps } from './workflow-launch-reconcile'
import { reservationOf } from './workflow-reservations'
import { advanceRuns } from './workflow-run-advance'
import {
  approveOffer,
  cancelRun,
  continueRunWait,
  dismissRun,
  releaseRun,
  retryRun,
  updateAutomationSettings
} from './workflow-run-commands'
import {
  SLOT_STEP_KINDS,
  SLOT_STEP_STATES,
  START_WORK_KINDS,
  listSteps,
  readOffer,
  readRun,
  readStep
} from './workflow-run-rows'
import { previewManualRuns, startManualRuns, type StartRunItem } from './workflow-run-start'
import { listRunSummaries, loadRunDetail, loadRunSummary } from './workflow-run-views'
import { WorkflowRevisions } from './workflow-revisions'
import { drainQueue, reresolveOffers } from './workflow-start-gates'
import { TICK_INTERVAL_MS, runTick, type TickState } from './workflow-tick'
import { evaluateWait } from './workflow-waits'

const MAX_ROUNDS_PER_PASS = 25
const FOLDER_KEY_PREFIX = 'folder:'

export type IssueWorkflowEngineOptions = {
  store: IssueStore
  interactiveOnly?: boolean
  service: IssuesService
  now?: () => number
  log?: (message: string, error?: unknown) => void
  /** What validation knows about a project; the host that owns pipelines, bots and workstreams supplies it. */
  validationContext?: (projectKey: string) => WorkflowValidationContext
  /** Called after each pass of the pump, for host state that follows the engine's rows. */
  onPassed?: () => void
}

type BranchRef = { repoId: string; branch: string }
type WaitRef = { runId: string; stepId: string }

export type PullRequestObservation = {
  repoId: string
  branch: string
  number: number
  state: 'open' | 'closed' | 'merged' | 'draft'
  headSha: string | null
}

/** The waiting merge waits whose start-work step ran on this repo and branch. */
function mergeWaitsOn(ctx: EngineContext, subject: BranchRef): WaitRef[] {
  const db = ctx.store.connection()
  const rows = db
    .prepare(
      `SELECT s.run_id, s.step_id FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE project_permitted(r.project_key) AND s.state = 'waiting' AND s.kind = 'wait' AND r.state IN ('waiting', 'pending')
       ORDER BY s.entered_at, s.rowid`
    )
    .all()
  const matches: WaitRef[] = []
  for (const row of rows) {
    const runId = readText(row, 'run_id')
    const stepId = readText(row, 'step_id')
    const run = readRun(db, runId)
    const step = readStep(db, runId, stepId)
    const wait = run
      ? readDefinition(db, run.workflowUid, run.workflowRev).steps[stepId]
      : undefined
    if (!run || !step || wait?.type !== 'wait') {
      continue
    }
    if (wait.for !== 'pr_merged' && wait.for !== 'branch_merged') {
      continue
    }
    const steps = listSteps(db, runId)
    const index = steps.findIndex((candidate) => candidate.stepId === stepId)
    const earlier = steps
      .slice(0, index === -1 ? steps.length : index)
      .findLast((candidate) => START_WORK_KINDS.includes(candidate.kind))
    if (
      earlier?.plan?.repoId === subject.repoId &&
      earlier.launchIntent?.branchName === subject.branch
    ) {
      matches.push({ runId, stepId })
    }
  }
  return matches
}

/**
 * The issue workflow engine: the after-write hook that creates runs, the serialized pump that
 * walks them, the tick, and the commands the RPC layer calls. Electron-free, like the issues
 * service it hangs off. Until ports are bound, runs are created and do not advance.
 */
export class IssueWorkflowEngine {
  readonly revisions: WorkflowRevisions
  private readonly ctx: EngineContext
  private readonly deps: DetectionDeps
  private readonly tickState: TickState = { replayFailures: new Map() }
  private boundPorts: WorkflowRuntimePorts | null = null
  private unsubscribePipelines: (() => void) | null = null
  private lock: Promise<unknown> = Promise.resolve()
  private draining: Promise<void> | null = null
  private dirty = false
  private ticking = false
  private timer: ReturnType<typeof setInterval> | null = null
  private pollRequests: CompletionFilter[] = []
  private guardRequests = new Map<string, BranchRef>()
  private reresolveRequested = false
  private validationContextProvider: (projectKey: string) => WorkflowValidationContext
  private workflowFiles: WorkflowFileStore | null = null
  private onPassed: (() => void) | undefined

  constructor(private readonly options: IssueWorkflowEngineOptions) {
    this.onPassed = options.onPassed
    this.ctx = {
      store: options.store,
      service: options.service,
      now: options.now ?? (() => Date.now()),
      ports: () => this.boundPorts,
      log:
        options.log ?? ((message, error) => console.error(`[issue-workflows] ${message}`, error)),
      probedAt: new Map()
    }
    this.deps = {
      liveWorkflows: (projectKey) => liveWorkflows(options.store.connection(), projectKey),
      reservationOf
    }
    this.validationContextProvider =
      options.validationContext ?? ((key) => this.hostlessContext(key))
    this.revisions = new WorkflowRevisions({
      ctx: this.ctx,
      validationContext: (key) => this.validationContextProvider(key)
    })
    this.unsubscribe = options.interactiveOnly
      ? () => {}
      : options.service.onChange(() => {
          if (!this.replaying) {
            this.replaying = true
            try {
              replayChangeLog(this.ctx, this.deps, this.tickState.replayFailures)
            } finally {
              this.replaying = false
            }
          }
          this.pump()
        })
  }

  private replaying = false
  private readonly unsubscribe: () => void

  dispose(): void {
    this.unsubscribe()
    this.stop()
    this.bindPorts(null)
    this.workflowFiles?.stop()
  }

  /** Replaces the hook that runs after each pass, once the host that follows the engine's rows is up. */
  setOnPassed(onPassed: (() => void) | undefined): void {
    this.onPassed = onPassed
  }

  /** Replaces what validation checks names against, once the host knows its pipelines and bots. */
  setValidationContext(provider: (projectKey: string) => WorkflowValidationContext): void {
    this.validationContextProvider = provider
  }

  private hostlessContext(projectKey: string): WorkflowValidationContext {
    const stored = readProject(this.options.store.connection(), projectKey)
    return {
      isFolderProject: projectKey.startsWith(FOLDER_KEY_PREFIX),
      pipelines: [],
      repoIds: stored?.sourceRepoIds ?? [],
      workstreams: [],
      bots: [],
      botsAvailable: true
    }
  }

  /** Schedules one pass; safe to call from anywhere, any number of times. */
  pump(): void {
    if (this.options.interactiveOnly) {
      return
    }
    this.dirty = true
    if (!this.draining) {
      this.draining = this.drain()
    }
  }

  /** Resolves once every scheduled pass, including the ones its own writes scheduled, has finished. */
  async settle(): Promise<void> {
    while (this.draining) {
      await this.draining
    }
  }

  private async drain(): Promise<void> {
    try {
      while (this.dirty) {
        this.dirty = false
        await this.exclusive(() => this.pass())
        this.onPassed?.()
      }
    } catch (error) {
      this.ctx.log(`pass failed: ${errorText(error)}`, error)
    } finally {
      this.draining = null
    }
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lock.then(work)
    this.lock = run.catch(() => undefined)
    return run
  }

  private async pass(): Promise<void> {
    if (!this.boundPorts) {
      return
    }
    for (let round = 0; round < MAX_ROUNDS_PER_PASS; round += 1) {
      let work = await advanceRuns(this.ctx)
      work += await reconcileSteps(this.ctx, ['launching'])
      work += drainQueue(this.ctx)
      work += await this.serviceRequests()
      if (work === 0) {
        return
      }
    }
  }

  private async serviceRequests(): Promise<number> {
    let work = 0
    try {
      for (const request of this.pollRequests.splice(0)) {
        work += await pollActiveSteps(this.ctx, request)
      }
      const only = [...this.guardRequests.values()]
      this.guardRequests.clear()
      for (const request of only) {
        await probeGuards(this.ctx, { force: true, only: request })
        for (const wait of mergeWaitsOn(this.ctx, request)) {
          work += (await evaluateWait(this.ctx, wait.runId, wait.stepId, { force: true })) ? 1 : 0
        }
      }
      await probeGuards(this.ctx)
      if (this.reresolveRequested) {
        this.reresolveRequested = false
        await reresolveOffers(this.ctx)
      }
    } catch (error) {
      this.ctx.log(`pump request failed: ${errorText(error)}`, error)
    }
    return work
  }

  /** Binds the launchers and host services, or unbinds them with null. Runs advance once bound. */
  bindPorts(ports: WorkflowRuntimePorts | null): void {
    this.unsubscribePipelines?.()
    this.unsubscribePipelines = null
    this.boundPorts = ports
    this.guardRequests.clear()
    if (ports) {
      this.unsubscribePipelines = ports.pipelines.onChanged(() => {
        this.reresolveRequested = true
        this.pump()
      })
      this.pump()
    }
  }

  /** Runs the tick now and then once every minute; the first tick runs here. */
  start(): void {
    if (this.timer) {
      return
    }
    void this.tick()
    this.timer = setInterval(() => void this.tick(), TICK_INTERVAL_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** One pass of the periodic work, then everything it set moving. Never runs two at once. */
  async tick(): Promise<void> {
    if (this.ticking) {
      return
    }
    this.ticking = true
    try {
      await this.exclusive(() => runTick(this.ctx, this.deps, this.tickState))
    } finally {
      this.ticking = false
    }
    this.pump()
    await this.settle()
    void this.workflowFiles?.rearm()
  }

  /**
   * A polled pull request is an accelerator: it makes the branch guards and merge waits for that
   * branch probe now. Dropped while ports are unbound, because the periodic probes recover it.
   */
  notePullRequest(input: PullRequestObservation): void {
    if (!this.boundPorts) {
      return
    }
    this.guardRequests.set(`${input.repoId}\0${input.branch}`, {
      repoId: input.repoId,
      branch: input.branch
    })
    this.pump()
  }

  /** A workstream record or bot item changed; the steps that launched it are asked how it is going. */
  noteWorkChanged(input: CompletionFilter = {}): void {
    this.pollRequests.push(input)
    this.pump()
  }

  /** Takes the cards of offers down after something other than the engine ended their runs. */
  noteOffersEnded(offerIds: string[]): void {
    for (const offerId of offerIds) {
      this.boundPorts?.attention.resolve({ kind: 'offer', offerId }, 'ended')
    }
  }

  /** What a manual run would do for each issue, for the Run on these dialog and `run` in the CLI. */
  async previewRuns(input: {
    workflowUid: string
    issueUids: string[]
  }): Promise<WorkflowRunPreview[]> {
    return previewManualRuns(this.ctx, input)
  }

  async startRuns(
    input: { workflowUid: string; workflowRev: number; items: StartRunItem[] },
    actor: IssueActor
  ): Promise<WorkflowRunSummary[]> {
    const runs = await startManualRuns(this.ctx, input, actor)
    this.pump()
    return runs
  }

  async approve(input: { offerId: string }, actor: IssueActor): Promise<WorkflowRunDetail> {
    const run = approveOffer(this.ctx, input.offerId, actor)
    this.pump()
    return run
  }

  /** `offerId` alone names the run too, for a caller that holds only the offer it was shown. */
  async dismiss(
    input: { runId?: string; offerId?: string },
    actor: IssueActor
  ): Promise<WorkflowRunDetail> {
    const runId =
      input.runId ??
      (input.offerId ? readOffer(this.options.store.connection(), input.offerId)?.runId : undefined)
    if (runId === undefined) {
      throw new IssuesError('not_found', 'Workflow offer not found')
    }
    const run = dismissRun(
      this.ctx,
      { runId, ...(input.offerId === undefined ? {} : { offerId: input.offerId }) },
      actor
    )
    this.pump()
    return run
  }

  async release(
    input: { runId: string; mode: 'now' | 'against-base' },
    actor: IssueActor
  ): Promise<WorkflowRunDetail> {
    const run = releaseRun(this.ctx, input, actor)
    this.pump()
    return run
  }

  async continueWait(
    input: { runId: string; stepId: string },
    actor: IssueActor
  ): Promise<WorkflowRunDetail> {
    const run = continueRunWait(this.ctx, input, actor)
    this.pump()
    return run
  }

  async retry(
    input: { runId: string; stepId?: string },
    actor: IssueActor
  ): Promise<WorkflowRunDetail> {
    const run = retryRun(this.ctx, input, actor)
    this.pump()
    return run
  }

  async cancel(
    input: { runId: string },
    actor: IssueActor
  ): Promise<{ run: WorkflowRunDetail; continuing: ContinuingWork[] }> {
    const result = cancelRun(this.ctx, input, actor)
    this.pump()
    return result
  }

  ownerSettings(input: IssueWorkflowSettings, actor: IssueActor) {
    const version = updateAutomationSettings(this.ctx, input, actor)
    if ('expected' in input) {
      this.pump()
    }
    return { ...this.hostSettings(), version }
  }

  async setPaused(
    input: { paused: true } | { paused: false; onResume: 'start' | 'dismiss' },
    actor: IssueActor
  ): Promise<void> {
    const expected = this.ownerSettings({ read: true }, actor).version
    this.ownerSettings({ expected, ...input }, actor)
  }

  async setHostMax(hostMaxActive: number): Promise<void> {
    const actor = { kind: 'human' } as const
    const expected = this.ownerSettings({ read: true }, actor).version
    this.ownerSettings({ expected, hostMaxActive }, actor)
  }

  /**
   * Test workflow: what a run would do for one issue, with nothing started or written. `yaml`
   * tests an unsaved draft, and `assume` maps step ids to the output each step ends with.
   */
  async testWorkflow(input: {
    projectKey: string
    slug: string
    yaml?: string
    issueUid: string
    assume?: Record<string, string>
  }): Promise<WorkflowDryRun> {
    const db = this.options.store.connection()
    const saved = readWorkflowBySlug(db, input.projectKey, input.slug)
    let definition: WorkflowDefinition
    if (input.yaml !== undefined) {
      definition = parseDraftDefinition(
        input.slug,
        input.yaml,
        this.validationContextProvider(input.projectKey)
      )
    } else if (saved?.liveRev) {
      definition = readDefinition(db, saved.uid, saved.liveRev)
    } else {
      throw new IssuesError('not_found', 'Workflow not found')
    }
    return dryRunWorkflow(this.ctx, {
      projectKey: input.projectKey,
      slug: input.slug,
      definition,
      workflowUid: saved?.uid ?? null,
      issueUid: input.issueUid,
      ...(input.assume === undefined ? {} : { assume: input.assume })
    })
  }

  /** The store that keeps each workflow's file in step with its live revision. `root` holds the project directories. */
  createFileStore(root: () => string): WorkflowFileStore {
    this.workflowFiles?.stop()
    this.workflowFiles = new WorkflowFileStore(root, this.revisions, this.ctx)
    return this.workflowFiles
  }

  /** The store created by `createFileStore`, or null before the host has made one. */
  get fileStore(): WorkflowFileStore | null {
    return this.workflowFiles
  }

  /** The issue database's read connection, for views over the engine's tables. Never write through it. */
  readConnection(): DatabaseSync {
    return this.options.store.connection()
  }

  /** The engine's clock, so callers that read its rows judge time the way the engine does. */
  now(): number {
    return this.ctx.now()
  }

  getRun(runId: string): WorkflowRunDetail {
    return loadRunDetail(this.options.store.connection(), runId)
  }

  runSummary(runId: string): WorkflowRunSummary {
    return loadRunSummary(this.options.store.connection(), runId)
  }

  listRuns(filter: {
    projectKeys: string[]
    states?: WorkflowRunState[]
    workflowUid?: string
    issueUid?: string
    beforeRunId?: string
    limit?: number
  }): WorkflowRunSummary[] {
    return listRunSummaries(this.options.store.connection(), filter)
  }

  /** The pause switch and the host's cap with what is counted against it. */
  hostSettings(): WorkflowHostSettings {
    const db = this.options.store.connection()
    const active = db
      .prepare(
        `SELECT COUNT(*) AS total FROM workflow_steps
         WHERE run_id IN (SELECT id FROM workflow_runs WHERE project_permitted(project_key)) AND state IN (SELECT value FROM json_each(?)) AND kind IN (SELECT value FROM json_each(?))`
      )
      .get(JSON.stringify(SLOT_STEP_STATES), JSON.stringify(SLOT_STEP_KINDS))
    const held = db
      .prepare(
        "SELECT COUNT(DISTINCT run_id) AS total FROM workflow_run_holds WHERE run_id IN (SELECT id FROM workflow_runs WHERE project_permitted(project_key) AND state='held') AND reason = 'paused'"
      )
      .get()
    const paused = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_PAUSED)
    return {
      paused: paused ? readText(paused, 'value') === '1' : false,
      hostMaxActive: hostMaxActive(db),
      activeOnHost: active ? readNumber(active, 'total') : 0,
      heldByPause: held ? readNumber(held, 'total') : 0
    }
  }
}
