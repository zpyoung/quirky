import { randomUUID } from 'node:crypto'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { Store } from './persistence'
import {
  getDefaultWorkspaceCleanupRules,
  normalizeWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../shared/workspace-cleanup-policy'
import { errorMessage } from '../shared/error-message'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun,
  WorkspaceCleanupRunRow,
  WorkspaceCleanupRunTrigger
} from '../shared/workspace-cleanup-run'
import { scanWorkspaceCleanup } from './ipc/workspace-cleanup-scan'
import {
  WorkspaceCleanupPassProgress,
  workspaceCleanupGeneration
} from './workspace-cleanup-pass-progress'
import type { WorkspaceCleanupScanOptions } from './ipc/workspace-cleanup-progress-emitter'
import {
  persistWorkspaceCleanupScanResult,
  readWorkspaceCleanupScanSnapshot
} from './workspace-cleanup-scan-snapshot'
import { hasTargetedWorkspaceCleanupScan } from './ipc/workspace-cleanup-scan-targets'
import type {
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanResult
} from '../shared/workspace-cleanup'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { measureRemovalSizes } from './workspace-cleanup-removal-sizes'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import {
  appendWorkspaceCleanupRun,
  readWorkspaceCleanupRunHistory
} from './workspace-cleanup-run-history'
import {
  evaluateWorkspaceCleanupPass,
  hasNewCleanupEntry,
  isWorkspaceCleanupSettingsChange,
  listEnabledWorkspaceCleanupRules,
  partitionDecidedWorkspaceCleanups,
  type DecidedCleanupWorkspace
} from './workspace-cleanup-enabled-rules'
import { ChatHistorySweepSchedule } from './workspace-cleanup-chat-history-schedule'
import {
  deferStartupRun,
  reportedWorkspaceCleanupNextRunAt,
  ScheduledCleanupPacer,
  SETTINGS_DEBOUNCE_MS,
  STARTUP_DELAY_MS
} from './workspace-cleanup-run-schedule'

export type WorkspaceCleanupRunnerDeps = {
  runtime: QuirkyRuntimeService
  store: Store
  /** Profile storage directory: the run history and space-analysis sidecars live here. */
  historyDirectory: string
}

/** Applies the user's cleanup rules to the workspaces this process owns, one run at a time. */
export class WorkspaceCleanupRunner {
  private current: Promise<WorkspaceCleanupRun> | null = null
  private reportedRunning = false
  // Every caller asking for the same rules while one evaluation runs shares it: reopened pages, several clients.
  private readonly previews = new Map<string, Promise<WorkspaceCleanupPreview>>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextRunAt: number | null = null
  private nextTrigger: WorkspaceCleanupRunTrigger | null = null
  private enabledRules = new Set<string>()
  private chatHistoryParts: ReadonlySet<string> = new Set()
  private unsubscribeEvents: (() => void) | null = null
  private unsubscribeSettings: (() => void) | null = null
  private started = false
  private readonly abort = new AbortController()
  private readonly pacer = new ScheduledCleanupPacer()
  private readonly chatHistory: ChatHistorySweepSchedule

  constructor(private readonly deps: WorkspaceCleanupRunnerDeps) {
    this.chatHistory = new ChatHistorySweepSchedule(deps.store, this.abort.signal)
  }

  start(): void {
    if (this.started) {
      return
    }
    this.started = true
    this.enabledRules = listEnabledWorkspaceCleanupRules(this.deps.store)
    this.chatHistoryParts = this.chatHistory.enabledParts()
    this.unsubscribeEvents = this.deps.runtime.onClientEvent(
      (event) => {
        if (event.type === 'reposChanged') {
          this.noteRulesChanged()
        }
      },
      // Counting as a consumer would turn on per-chunk terminal output scanning on headless hosts.
      { consumesTerminalSideEffects: false }
    )
    this.unsubscribeSettings =
      this.deps.store.onSettingsChanged((updates) => {
        if (isWorkspaceCleanupSettingsChange(updates)) {
          this.noteRulesChanged()
        }
      }) ?? null
    this.schedule(STARTUP_DELAY_MS, 'startup')
    // Only the untouched startup timer moves: a rules change or a run asked for meanwhile wins.
    void deferStartupRun(this.deps.historyDirectory, (delayMs) => {
      if (this.timer && this.nextTrigger === 'startup') {
        this.schedule(delayMs, 'startup')
      }
    })
  }

  stop(): void {
    this.unsubscribeEvents?.()
    this.unsubscribeEvents = null
    this.unsubscribeSettings?.()
    this.unsubscribeSettings = null
    this.started = false
    clearTimeout(this.timer ?? undefined)
    this.timer = null
    this.nextRunAt = null
    this.abort.abort()
  }

  /** The same scan desktop IPC runs, over the repos this host owns; clients merge hosts themselves. */
  async scan(
    args: WorkspaceCleanupScanArgs,
    options: WorkspaceCleanupScanOptions
  ): Promise<WorkspaceCleanupScanResult> {
    const result = await scanWorkspaceCleanup(this.deps.store, args, {
      ...options,
      getOrchestrationDb: () => this.deps.runtime.getExistingOrchestrationDb()
    })
    // Persist only fleet scans: even empty targeted results would wipe the broad snapshot.
    if (!hasTargetedWorkspaceCleanupScan(args)) {
      void persistWorkspaceCleanupScanResult(this.deps.historyDirectory, args, result)
    }
    return result
  }

  /** The host's last broad scan snapshot, persisted by its own scans. */
  readCachedScan(): Promise<WorkspaceCleanupScanResult | null> {
    return readWorkspaceCleanupScanSnapshot(this.deps.historyDirectory)
  }

  isRunning(): boolean {
    return this.current !== null
  }

  /** Runs now, or joins a run already going: runs never overlap. */
  runNow(
    trigger: Extract<WorkspaceCleanupRunTrigger, 'run-now' | 'cli'>
  ): Promise<WorkspaceCleanupRun> {
    return this.current ?? this.track(this.execute(trigger))
  }

  /** What a run would do now, removing nothing; `rules` previews other global rules. */
  preview(rules?: unknown): Promise<WorkspaceCleanupPreview> {
    const effective =
      rules !== undefined ? normalizeWorkspaceCleanupRules(rules) : this.globalRules()
    const key = JSON.stringify(effective)
    const shared = this.previews.get(key)
    if (shared) {
      return shared
    }
    const evaluation = this.evaluatePreview(effective)
    this.previews.set(key, evaluation)
    void evaluation
      .catch(() => undefined)
      .finally(() => {
        if (this.previews.get(key) === evaluation) {
          this.previews.delete(key)
        }
      })
    return evaluation
  }

  private async evaluatePreview(rules: WorkspaceCleanupRules): Promise<WorkspaceCleanupPreview> {
    const evaluatedAt = Date.now()
    const decided = await this.evaluate(rules, evaluatedAt)
    return { evaluatedAt, rows: decided.map(({ ref, evaluation }) => ({ ...ref, evaluation })) }
  }

  async report(): Promise<WorkspaceCleanupReport> {
    const { historyDirectory, store } = this.deps
    const [runs, checkpoint] = await Promise.all([
      readWorkspaceCleanupRunHistory(historyDirectory),
      WorkspaceCleanupPassProgress.open(
        historyDirectory,
        workspaceCleanupGeneration(historyDirectory, store)
      )
    ])
    const running = this.isRunning()
    if (running) {
      this.reportedRunning = true
    }
    return {
      runs,
      running,
      ...(checkpoint.lastCompleted ? { progress: checkpoint.lastCompleted } : {}),
      nextRunAt: reportedWorkspaceCleanupNextRunAt({
        nextRunAt: this.nextRunAt,
        nextTrigger: this.nextTrigger,
        rulesOn: this.enabledRules.size > 0,
        chatHistoryOn: this.chatHistoryParts.size > 0,
        chatHistoryDueAt: () => this.chatHistory.hourlyDueAt()
      })
    }
  }

  private globalRules(): WorkspaceCleanupRules {
    return this.deps.store.getSettings().workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
  }

  private schedule(delayMs: number, trigger: WorkspaceCleanupRunTrigger): void {
    clearTimeout(this.timer ?? undefined)
    this.nextRunAt = Date.now() + delayMs
    this.nextTrigger = trigger
    this.timer = setTimeout(() => {
      this.timer = null
      void this.runScheduled(trigger)
    }, delayMs)
    this.timer.unref?.()
  }

  private async runScheduled(trigger: WorkspaceCleanupRunTrigger): Promise<void> {
    let ranMs = 0
    try {
      // A run already going may have read the rules before the change that scheduled this one.
      await this.current?.catch(() => undefined)
      // Off by default: with nothing due, a scheduled run costs nothing and leaves no record.
      if (
        this.started &&
        (this.enabledRules.size > 0 || this.chatHistory.isDue(trigger, Date.now()))
      ) {
        ranMs = await this.pacer.measureRun(() => this.current ?? this.track(this.execute(trigger)))
      }
    } catch (error) {
      console.error('[workspace-cleanup] Scheduled run failed', error)
    } finally {
      // A rule change during this run already queued its own run; don't push it out an hour.
      if (this.started && !this.timer) {
        this.schedule(this.pacer.nextDelayMs(ranMs), 'hourly')
      }
    }
  }

  private noteRulesChanged(): void {
    const previous = this.enabledRules
    const chatHistoryWasOn = this.chatHistoryParts
    this.enabledRules = listEnabledWorkspaceCleanupRules(this.deps.store)
    this.chatHistoryParts = this.chatHistory.enabledParts()
    if (
      hasNewCleanupEntry(this.enabledRules, previous) ||
      hasNewCleanupEntry(this.chatHistoryParts, chatHistoryWasOn)
    ) {
      this.schedule(SETTINGS_DEBOUNCE_MS, 'settings')
    }
  }

  private track(run: Promise<WorkspaceCleanupRun>): Promise<WorkspaceCleanupRun> {
    this.current = run
    this.reportedRunning = false
    void run.finally(() => {
      if (this.current === run) {
        this.current = null
        this.reportedRunning = false
      }
    })
    return run
  }

  private evaluate(
    globalRules: WorkspaceCleanupRules,
    now: number,
    progress?: WorkspaceCleanupPassProgress
  ): Promise<DecidedCleanupWorkspace[]> {
    return evaluateWorkspaceCleanupPass({
      store: this.deps.store,
      runtime: this.deps.runtime,
      historyDirectory: this.deps.historyDirectory,
      globalRules,
      now,
      signal: this.abort.signal,
      progress
    })
  }

  private async execute(trigger: WorkspaceCleanupRunTrigger): Promise<WorkspaceCleanupRun> {
    const startedAt = Date.now()
    const rows: WorkspaceCleanupRunRow[] = []
    let error: string | undefined
    try {
      const { historyDirectory, store } = this.deps
      const generation = workspaceCleanupGeneration(historyDirectory, store)
      const isCurrentGeneration = () =>
        generation === workspaceCleanupGeneration(historyDirectory, store)
      const progress =
        this.enabledRules.size > 0
          ? await WorkspaceCleanupPassProgress.open(historyDirectory, generation)
          : undefined
      // With no rule on every workspace is kept unwatched, so skip the Git reads behind that verdict.
      const decided = progress ? await this.evaluate(this.globalRules(), startedAt, progress) : []
      const { keptRows, removals } = partitionDecidedWorkspaceCleanups(decided)
      rows.push(...keptRows)
      await measureRemovalSizes(
        removals.filter(({ workspace }) => !workspace.input.git.prunableRegistration),
        this.abort.signal
      )
      // Nested checkouts first, so a parent's removal never sweeps a child it did not re-check.
      removals.sort((a, b) => b.ref.path.length - a.ref.path.length)
      const removalResults = await removeWorkspacesForCleanup({
        runtime: this.deps.runtime,
        store: this.deps.store,
        globalRules: () => this.globalRules(),
        removals,
        now: () => Date.now(),
        signal: this.abort.signal,
        progress,
        isCurrentGeneration
      })
      for (const { ref, reason, outcome } of removalResults) {
        rows.push({ ...ref, reason, ...outcome })
      }
      if (progress && !this.abort.signal.aborted) {
        if (!isCurrentGeneration()) {
          throw new Error(
            'Workspace cleanup settings or project ownership changed during the pass.'
          )
        }
        await progress.save(Date.now())
      }
    } catch (cause) {
      error = errorMessage(cause)
    }
    // After removals, so this run's deleted workspaces are gone from disk; a rule failure doesn't block it.
    const sweep = await this.chatHistory.sweepIfDue(trigger, startedAt)
    const run = summarizeWorkspaceCleanupRun({
      id: randomUUID(),
      trigger,
      startedAt,
      finishedAt: Date.now(),
      rows,
      chatHistory: sweep.chatHistory,
      error: [error, sweep.error].filter(Boolean).join('\n') || undefined
    })
    const persist = shouldRecordRun(run)
    if (persist) {
      await appendWorkspaceCleanupRun(this.deps.historyDirectory, run).catch((cause) => {
        console.error('[workspace-cleanup] Could not save the run report', cause)
      })
    }
    // Clear `current` atomically before notifying so no late `report()` can return `running: true` without a finish event.
    const shouldNotify = persist || this.reportedRunning
    this.current = null
    this.reportedRunning = false
    if (shouldNotify) {
      const { rows: _rows, ...summary } = run
      this.deps.runtime.notifyWorkspaceCleanupRunFinished(summary)
    }
    return run
  }
}

/** Scheduled runs that matched nothing and changed nothing leave no receipt. */
function shouldRecordRun(run: WorkspaceCleanupRun): boolean {
  const isScheduled = run.trigger === 'startup' || run.trigger === 'hourly'
  const onlyUnmatched =
    run.counts.removed === 0 &&
    run.counts.archived === 0 &&
    run.counts.failed === 0 &&
    run.rows.every((row) => row.outcome === 'kept' && row.reason === undefined)
  return !isScheduled || run.error !== undefined || run.chatHistory !== undefined || !onlyUnmatched
}
