import {
  AutomationDispatchCancelledError,
  requestAutomationDispatch,
  type AutomationRendererChannel
} from './automation-dispatch-request'
export type { AutomationRendererChannel } from './automation-dispatch-request'
import type { Store } from '../persistence'
import {
  isFinalAutomationRunStatus,
  type Automation,
  type AutomationDispatchResult,
  type AutomationPrecheckResult,
  type AutomationRun
} from '../../shared/automations-types'
import type { AutomationUsageClient } from '../usage/usage-service-protocol'
import { failedPrecheckResult, runAutomationPrecheck } from './precheck-runner'
import {
  captureLegacyRunTarget,
  resolveAutomationRunTarget,
  type AutomationRunTargetResult
} from './run-target-resolution'
import { writeAutomationRunUsage } from './run-usage-collection'
import type { HeadlessAutomationDispatcher } from './headless-dispatch'
import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'
import { clearAutomationDispatchTokens } from './dispatch-tokens'
import {
  AutomationRunCompletionWatcher,
  type AutomationRunTerminalObserver
} from './run-completion-watcher'
import { createCoalescingKeyedRunner } from '../../shared/coalescing-keyed-runner'
import { createAutomationRunWriter, type AutomationRunWriter } from './automation-run-writer'
import { reportAutomationScheduleDrift } from './schedule-drift-report'
import {
  describeScheduledRefusal,
  missedBeyondGrace,
  recordMissedRun,
  recordRefusedAutomationRun,
  recordUnevaluableAutomation,
  WSL_MOVE_OWNED_BY_HOST
} from './dispatch-refusal'
import { AutomationWakeGate } from './automation-wake-settle'
import type {
  AutomationsChangedPayload,
  PublishAutomationsChanged
} from '../../shared/runtime-client-events'
import { offerAvatarAutomationRun } from '../avatar/avatar-started-work'
import { recordAutomationRunEnd } from '../needs-you/sources/automation-run'
const SSH_SCHEDULER_FENCED = 'This automation’s SSH host is held by its Quirky server.'

const DEFAULT_TICK_MS = 60 * 1000

const MANUAL_RUN_CANCELLED_ERROR = 'Quirky cancelled this run before it launched.'

export class AutomationService {
  private readonly store: Store
  private readonly tickMs: number
  private timer: ReturnType<typeof setInterval> | null = null
  private webContents: AutomationRendererChannel | null = null
  private rendererReady = false
  private readonly duePasses = createCoalescingKeyedRunner<void>()
  private stopped = false
  private dispatchGeneration = 0
  private readonly claudeUsage: AutomationUsageClient | null
  private readonly codexUsage: AutomationUsageClient | null
  private readonly allowRemoteHostScheduling: boolean
  private readonly headlessDispatcher: HeadlessAutomationDispatcher | null
  private readonly chatDispatcher: HeadlessAutomationDispatcher | null
  private readonly automationLanes = new Map<string, Promise<void>>()
  /** Set on a headless host: closes completed, unused run terminals now; resolves how many. */
  releaseFinishedRunTerminals: (() => Promise<number>) | null = null
  private readonly publish: PublishAutomationsChanged | null
  private readonly runs: AutomationRunWriter
  private readonly completionWatcher: AutomationRunCompletionWatcher | null
  /** Installed by desktop IPC registration, where external probes live; null on
   *  runtime servers. Quirky's own automation traffic parks queued external
   *  probes behind this lease, whichever transport carried it. */
  externalProbePriority: (<T>(run: () => T) => T) | null = null
  readonly wakeGate = new AutomationWakeGate()

  constructor(
    store: Store,
    opts: {
      tickMs?: number
      claudeUsage?: AutomationUsageClient
      codexUsage?: AutomationUsageClient
      allowRemoteHostScheduling?: boolean
      headlessDispatcher?: HeadlessAutomationDispatcher
      chatDispatcher?: HeadlessAutomationDispatcher
      terminalObserver?: AutomationRunTerminalObserver
      isHostQuitting?: () => boolean
      /** False while asleep, in a dark wake, or just woken; scheduled passes wait for it. */
      wakeSettled?: () => boolean
      onAutomationsChanged?: PublishAutomationsChanged
    } = {}
  ) {
    this.store = store
    this.tickMs = opts.tickMs ?? DEFAULT_TICK_MS
    this.claudeUsage = opts.claudeUsage ?? null
    this.codexUsage = opts.codexUsage ?? null
    this.allowRemoteHostScheduling = opts.allowRemoteHostScheduling ?? false
    this.headlessDispatcher = opts.headlessDispatcher ?? null
    this.chatDispatcher = opts.chatDispatcher ?? null
    if (opts.wakeSettled) {
      this.wakeGate.settled = opts.wakeSettled
    }
    this.publish = opts.onAutomationsChanged ?? null
    this.runs = createAutomationRunWriter(store, this.publish)
    this.completionWatcher = opts.terminalObserver
      ? new AutomationRunCompletionWatcher({
          observer: opts.terminalObserver,
          readRun: (automationId, runId) =>
            this.store.listAutomationRuns(automationId).find((entry) => entry.id === runId) ?? null,
          markDispatchResult: (result) => this.markDispatchResult(result),
          isHostQuitting: opts.isHostQuitting
        })
      : null
  }

  /** CRUD callers publish through the service so every authority write lands on
   *  the same local + runtime client-event pair. */
  publishAutomationsChanged(payload: AutomationsChangedPayload = {}): void {
    this.publish?.(payload)
  }

  setWebContents(webContents: AutomationRendererChannel | null): void {
    this.webContents = webContents
    this.rendererReady = false
  }

  setRendererReady(): void {
    this.rendererReady = true
    // Why: the renderer publishes the desktop window graph, so only after it
    // attaches can an unresolvable pane mean a lost terminal rather than "not yet".
    this.completionWatcher?.markTerminalSurfaceReady()
    void this.evaluateDueRuns()
  }

  start(): void {
    if (this.timer) {
      return
    }
    this.stopped = false
    this.timer = setInterval(() => {
      void this.evaluateDueRuns()
    }, this.tickMs)
    this.completionWatcher?.reconcileRetainedRuns(this.store.listAutomationRuns())
    reportAutomationScheduleDrift(this.store.listAutomations())
    // Why: headless serve never gets a renderer-ready IPC, but due runs still
    // need the same startup catch-up pass desktop gets after renderer attach.
    if (this.rendererReady || this.headlessDispatcher) {
      // Serve adopts its daemon PTYs and publishes its graph before start(), so
      // its terminal surface is already as answerable as it will get.
      this.completionWatcher?.markTerminalSurfaceReady()
      void this.evaluateDueRuns()
    }
  }

  stop(): void {
    this.stopped = true
    this.dispatchGeneration += 1
    this.completionWatcher?.dispose()
    if (!this.timer) {
      return
    }
    clearInterval(this.timer)
    this.timer = null
  }

  async runNow(automationId: string): Promise<AutomationRun> {
    const generation = this.dispatchGeneration
    const listed = this.store.listAutomations().find((entry) => entry.id === automationId)
    if (!listed) {
      throw new Error('Automation not found.')
    }
    if (this.hasFencedSshTarget(listed)) {
      throw new Error(SSH_SCHEDULER_FENCED)
    }
    const automation = captureLegacyRunTarget(this.store, listed, this.allowRemoteHostScheduling)
    const target = this.resolveTarget(automation)
    const run = await this.runs.createRun(automation, Date.now(), 'manual')
    // The saved pending row is the acknowledgement; the lane owns execution behind earlier launches.
    void this.requestDispatch(automation, run, target, generation)
      .catch((error: unknown) => this.recordFailedLaunch(run, generation, error))
      .catch((writeError: unknown) =>
        console.error('[automations] could not record a failed launch', writeError)
      )
    return run
  }

  /** Only an unlaunched run fails; a flush error after launch is not a launch failure. A run a
   *  stop or a newer generation cancelled says so instead of staying queued. */
  private async recordFailedLaunch(run: AutomationRun, generation: number, error: unknown) {
    const current = this.store.listAutomationRuns(run.automationId).find((r) => r.id === run.id)
    if (current?.status !== 'pending' && current?.status !== 'dispatching') {
      return
    }
    const cancelled =
      error instanceof AutomationDispatchCancelledError ||
      this.stopped ||
      generation !== this.dispatchGeneration
    const message = cancelled
      ? MANUAL_RUN_CANCELLED_ERROR
      : error instanceof Error
        ? error.message
        : String(error)
    await this.markDispatchResult({ runId: run.id, status: 'dispatch_failed', error: message })
  }

  /** The run-history row doc:94 pairs with the typed refusal an execute fence throws. */
  async recordRefusedRun(automationId: string): Promise<void> {
    const automation = this.store.listAutomations().find((entry) => entry.id === automationId)
    if (automation) {
      await recordRefusedAutomationRun({
        store: this.store,
        runs: this.runs,
        automation,
        allowRemoteHostScheduling: this.allowRemoteHostScheduling
      })
    }
  }

  async runPrecheck(automationId: string, runId: string): Promise<AutomationPrecheckResult | null> {
    const automation = this.store.listAutomations().find((entry) => entry.id === automationId)
    if (!automation) {
      throw new Error('Automation not found.')
    }
    const run = this.store.listAutomationRuns(automationId).find((entry) => entry.id === runId)
    if (!run) {
      throw new Error('Automation run not found.')
    }
    if (run.trigger !== 'scheduled' || !automation.precheck) {
      return null
    }
    const target = this.resolveTarget(automation)
    if (!target.ok) {
      return failedPrecheckResult(automation.precheck, Date.now(), target.error)
    }
    return await runAutomationPrecheck({
      precheck: automation.precheck,
      target:
        automation.executionTargetType === 'ssh'
          ? { type: 'ssh', cwd: target.cwd, connectionId: automation.executionTargetId }
          : { type: 'local', cwd: target.cwd }
    })
  }

  async markDispatchResult(result: AutomationDispatchResult): Promise<AutomationRun> {
    const run = await this.runs.updateRun(result)
    clearAutomationDispatchTokens(run.automationId, run.id)
    if (!isFinalAutomationRunStatus(run.status)) {
      if (run.status === 'dispatched') {
        this.completionWatcher?.watch(run)
      }
      return run
    }
    this.completionWatcher?.forget(run.id)
    offerAvatarAutomationRun(run)
    recordAutomationRunEnd(run)
    // Why: the renderer's mark-completed effect can re-fire for the same run
    // before refresh() flips its status snapshot off 'dispatched'. Re-running
    // collectRunUsage advances the attribution window and can rewrite an
    // already-collected 'known' usage to 'unavailable'/'ambiguous_session'.
    if (run.usage) {
      return run
    }
    return await writeAutomationRunUsage({
      store: this.store,
      runs: this.runs,
      run,
      claudeUsage: this.claudeUsage,
      codexUsage: this.codexUsage
    })
  }

  /** A tick during a pass queues one more pass at that tick's time; later ticks replace it, so a pass spanning two or more ticks catches up only the newest one. */
  private evaluateDueRuns(): Promise<void> {
    const now = Date.now()
    return this.duePasses('due', 'due', async () => {
      if (this.stopped) {
        return
      }
      // A run started in a dark wake is cut off by the next sleep.
      const wakeGateDelayMs = this.wakeGate.admit(this.store, now, this.tickMs)
      if (wakeGateDelayMs === null) {
        return
      }
      const generation = this.dispatchGeneration
      for (const automation of this.store.listAutomations()) {
        if (this.stopped || generation !== this.dispatchGeneration) {
          break
        }
        if (
          !automation.enabled ||
          automation.nextRunAt > now ||
          this.hasFencedSshTarget(automation)
        ) {
          continue
        }
        // Isolated per record (#16303): an unreadable schedule throws out of the
        // occurrence math, and an uncaught throw here skipped every later due row.
        try {
          await this.evaluateAutomation(automation, now, wakeGateDelayMs)
        } catch (error) {
          if (
            !(error instanceof AutomationDispatchCancelledError) &&
            !this.stopped &&
            generation === this.dispatchGeneration &&
            !this.hasFencedSshTarget(automation) &&
            this.store.listAutomations().some((current) => current.id === automation.id)
          ) {
            await recordUnevaluableAutomation({ runs: this.runs, automation, error })
          }
        }
      }
    }).catch((error: unknown) => console.error('[automations] scheduler pass failed', error))
  }

  private async evaluateAutomation(
    listed: Automation,
    now: number,
    wakeGateDelayMs: number
  ): Promise<void> {
    const generation = this.dispatchGeneration
    const automation = captureLegacyRunTarget(this.store, listed, this.allowRemoteHostScheduling)
    const scheduledFor = this.store.getLatestAutomationOccurrence(automation, now)
    if (scheduledFor === null) {
      await this.runs.advanceNextRun(automation.id, now)
      return
    }
    if (missedBeyondGrace({ automation, scheduledFor, now, wakeGateDelayMs })) {
      await recordMissedRun({ runs: this.runs, automation, scheduledFor })
      await this.runs.advanceNextRun(automation.id, now)
      return
    }

    // Resolved before the run exists: a refusal repeats every occurrence, and a
    // */5 automation would otherwise write ~288 identical rows a day — past
    // retention, which would evict the automation's real history.
    const target = this.resolveTarget(automation)
    const canDispatch =
      automation.launchSurface === 'chat'
        ? Boolean(this.chatDispatcher)
        : this.canDispatchToRenderer() || Boolean(this.headlessDispatcher)
    const refusal = describeScheduledRefusal({ target, canDispatch })
    // The WSL host runs this one now; a skip per tick would only churn the retained local copy.
    if (refusal === WSL_MOVE_OWNED_BY_HOST) {
      await this.runs.advanceNextRun(automation.id, now)
      return
    }
    if (refusal && (await this.runs.repeatSkip(automation.id, refusal, scheduledFor))) {
      await this.runs.advanceNextRun(automation.id, now)
      return
    }

    await this.requestDispatch(
      automation,
      await this.runs.createRun(automation, scheduledFor),
      target,
      generation
    )
    await this.runs.advanceNextRun(automation.id, now)
  }

  private resolveTarget(automation: Automation): AutomationRunTargetResult {
    if (this.hasFencedSshTarget(automation)) {
      return { ok: false, error: SSH_SCHEDULER_FENCED }
    }
    return resolveAutomationRunTarget(this.store, automation, {
      allowRemoteHostScheduling: this.allowRemoteHostScheduling
    })
  }

  private hasFencedSshTarget(automation: Automation): boolean {
    return (
      automation.executionTargetType === 'ssh' &&
      this.store.getSshTarget(automation.executionTargetId)?.quirkydFence !== undefined
    )
  }

  private canDispatchToRenderer(): boolean {
    const webContents = this.webContents
    return Boolean(webContents && !webContents.isDestroyed() && this.rendererReady)
  }

  /**
   * One run of an automation at a time claims, prechecks, picks, prompts and records its agent,
   * and headless retention closes that automation's terminals in the same lane, so no two ever
   * claim one pane. Held only until the run is dispatched, never while its agent works.
   */
  runInAutomationLane<T>(automationId: string, operation: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.automationLanes, automationId, operation)
  }

  private requestDispatch(
    automation: Automation,
    run: AutomationRun,
    target: AutomationRunTargetResult,
    generation: number
  ): Promise<AutomationRun> {
    return this.runInAutomationLane(automation.id, () =>
      requestAutomationDispatch(
        {
          store: this.store,
          runs: this.runs,
          isActive: () => !this.stopped && generation === this.dispatchGeneration,
          getRenderer: () => (this.canDispatchToRenderer() ? this.webContents : null),
          headlessDispatcher:
            automation.launchSurface === 'chat' ? this.chatDispatcher : this.headlessDispatcher,
          resolveTarget: (current) => this.resolveTarget(current),
          runPrecheck: () => this.runPrecheck(automation.id, run.id),
          markDispatchResult: (result) => this.markDispatchResult(result),
          watchRun: (dispatched) => this.completionWatcher?.watch(dispatched)
        },
        automation,
        run,
        target
      )
    )
  }
}
