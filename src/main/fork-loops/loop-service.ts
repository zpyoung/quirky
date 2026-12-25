import { randomUUID } from 'node:crypto'
import type { AdaptiveIterationDetail } from '../../shared/fork-loops/adaptive-iteration-detail'
import type { IterationDetail } from '../../shared/fork-loops/api'
import type {
  LoopConfig,
  LoopCreateInput,
  LoopEditPatch,
  LoopErrorCode,
  LoopSnapshot,
  QueueOp
} from '../../shared/fork-loops/loop-types'
import type { RuntimeTerminalFocus } from '../../shared/runtime-terminal-contracts'
import { requireLaunchedTabIdentity } from './agent-session-relaunch'
import { LoopCheckpointControls } from './loop-checkpoint-controls'
import { LoopStoreError, type LoopPatch, type StoredLoop } from './loop-database'
import { resolvePane } from './loop-agent-session'
import { LoopDriver, type LoopDriverDeps, type LoopDriverRuntime } from './loop-driver'
import { editedLoopConfig, withAddedIterations } from './loop-config-edit'
import { assertLoopJudgeable, assertLoopSupported } from './loop-config-support'
import { ensureLoopNotesFile } from './loop-notes-file'
import { loopBudgetSummary } from './loop-budget-accounting'
import { isLoopsOwnAgent, type LoopCaller } from './loop-caller'
import { assertMayEditLoop, assertMayResumeLoop, assertNotOwnAgent } from './loop-limit-guard'
import { recordPauseRequest, resumePatch, reviewedAttempt } from './loop-pause-request'
import type { LoopOwnerDecisions } from './loop-owner-decisions'
import { recoverGoneWork } from './loop-paid-iteration'
import { finishedIterationsOf } from './loop-finished-iterations'
import { LoopServiceAgents } from './loop-service-agents'
import { loopSnapshotOf } from './loop-snapshot'
import type { LoopStore } from './loop-store'

export type LoopServiceRuntime = LoopDriverRuntime & {
  focusTerminal?(
    handle: string,
    options?: { navigateHost?: boolean }
  ): Promise<RuntimeTerminalFocus>
}

export type LoopServiceDeps = {
  store: LoopStore
  runtime: LoopServiceRuntime
  driverDeps: Omit<LoopDriverDeps, 'store' | 'runtime' | 'changed' | 'notify'>
  notify: LoopDriverDeps['notify']
  ownerDecisions?: LoopOwnerDecisions
  /** Adaptive details of a loop's iterations by `n.attempt`. */
  iterationDetails?(loop: StoredLoop): ReadonlyMap<string, AdaptiveIterationDetail>
  closeDatabase?(): void
  isEvaluatorAvailable?(agent: LoopCreateInput['agent']): boolean
  now?(): number
  newId?(): string
}

type LoopListener = (snapshot: LoopSnapshot) => void

function fail(code: LoopErrorCode, message: string): never {
  throw new LoopStoreError(code, message)
}

function isEnded(loop: StoredLoop): boolean {
  return loop.state === 'completed' || loop.state === 'stopped'
}

function slugFor(name: string, id: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `${base || 'loop'}-${id.slice(0, 8)}`
}

function assertExpectedRevision(current: number, expected: number | undefined): void {
  if (expected !== undefined && expected !== current) {
    fail('loop_changed', 'The loop changed since you looked at it. Check it, then try again.')
  }
}

/**
 * Owns every loop in this process: persists them, runs one driver per active loop, and publishes
 * a snapshot after each mutation. Reconciliation of loops left running by a previous process
 * happens on `start()`, which every entry point also calls so the database opens lazily.
 */
export class LoopService {
  private readonly drivers = new Map<string, LoopDriver>()
  private readonly listeners = new Set<LoopListener>()
  private started = false
  private readonly pruned = new Set<string>()

  private readonly checkpointControls: LoopCheckpointControls | null
  private readonly agents: LoopServiceAgents

  constructor(private readonly deps: LoopServiceDeps) {
    this.agents = new LoopServiceAgents(deps)
    const { store, driverDeps } = deps
    this.checkpointControls = driverDeps.checkpoints
      ? new LoopCheckpointControls({
          loops: store,
          recording: driverDeps.checkpoints,
          runtime: deps.runtime,
          decisions: deps.ownerDecisions,
          isDriving: (loopId) => this.drivers.get(loopId)?.isRunning() ?? false,
          publish: (loopId) => void this.publish(loopId)
        })
      : null
  }

  checkpoints(): LoopCheckpointControls {
    this.start()
    return (
      this.checkpointControls ??
      fail('loop_checkpoint_unavailable', 'This host does not keep loop checkpoints')
    )
  }

  /** Idempotent. Never resumes anything: interrupted loops come back paused. */
  start(): void {
    if (this.started) {
      return
    }
    this.started = true
    const { store, driverDeps } = this.deps
    this.deps.ownerDecisions?.recover()
    this.pruneEndedIterations()
    const endedAt = this.now()
    for (const loop of store.listLoops()) {
      const isActive = loop.state === 'running' || loop.state === 'needs-you'
      recoverGoneWork({ ...driverDeps, store }, loop, { endedAt, closesIterations: isActive })
      if (!isActive) {
        continue
      }
      store.updateLoop(loop.id, {
        state: 'paused',
        pauseReason: 'interrupted-by-restart',
        pauseDetail: null
      })
      this.publish(loop.id)
    }
    this.checkpointControls?.start()
  }

  onChange(listener: LoopListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  list(filter: { worktreeId?: string } = {}): LoopSnapshot[] {
    this.start()
    return this.deps.store.listLoops(filter).map((loop) => this.snapshot(loop))
  }

  get(loopId: string): LoopSnapshot | null {
    this.start()
    const loop = this.deps.store.getLoop(loopId)
    return loop ? this.snapshot(loop) : null
  }

  /** Finished iterations of one loop, oldest first, with the evidence tails the snapshot omits. */
  listIterations(
    loopId: string,
    opts: { limit?: number } = {},
    caller?: LoopCaller
  ): IterationDetail[] {
    const loop = this.getOrThrow(loopId)
    const { driverDeps, runtime, store } = this.deps
    return finishedIterationsOf(loop, {
      rows: store.listIterations(loopId, { ...opts, finishedOnly: true }),
      isOwnAgent: caller !== undefined && isLoopsOwnAgent(caller, loop, runtime),
      goals: loop.objective ? this.deps.iterationDetails?.(loop) : undefined,
      handoffs: driverDeps.handoffs.records.list(loopId),
      advice: driverDeps.referee?.records.list(loopId) ?? []
    })
  }

  async create(input: LoopCreateInput): Promise<LoopSnapshot> {
    this.start()
    const { store, runtime, driverDeps } = this.deps
    if (typeof runtime.launchAgentTerminal !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot launch an agent terminal')
    }
    const targets = await driverDeps.targets(input.worktreeId)
    const { agent, config, worktreeId, launchOverrides = null } = input
    assertLoopSupported({ agent, config, workspaceKind: targets.workspace.kind }, this.deps)
    assertLoopJudgeable({ agent, config }, this.deps.isEvaluatorAvailable)
    await this.agents.assertPlanFits({ id: null, agent, launchOverrides, worktreeId, config })
    const warnings = store
      .listLoops({ worktreeId: input.worktreeId })
      .some((loop) => loop.state === 'running' || loop.state === 'needs-you')
      ? ['worktree-has-running-loop']
      : []
    const launched = await requireLaunchedTabIdentity(
      runtime,
      await runtime.launchAgentTerminal(`id:${input.worktreeId}`, {
        agent: input.agent,
        prompt: '',
        title: input.name,
        ...(input.launchOverrides ? { launchOverrides: input.launchOverrides } : {})
      })
    )
    const id = this.deps.newId?.() ?? randomUUID()
    let inserted = false
    try {
      const slug = slugFor(input.name, id)
      await ensureLoopNotesFile(targets.workspace, slug)
      // paused until the queue is seeded so a failure here never leaves a persisted running loop
      store.insertLoop({
        id,
        worktreeId: input.worktreeId,
        workspaceKind: targets.workspace.kind,
        executionHostId: targets.executionHostId,
        name: input.name,
        slug,
        agent: input.agent,
        preset: input.preset,
        config: input.config,
        state: 'paused',
        pauseReason: 'interrupted-by-restart',
        launchOverrides: input.launchOverrides ?? null,
        tabId: launched.tabId,
        paneKey: launched.paneKey,
        ptyId: launched.ptyId
      })
      inserted = true
      for (const body of input.queueItems ?? []) {
        store.applyQueueOp(id, { op: 'add', body })
      }
      store.updateLoop(id, { state: 'running', pauseReason: null, pauseDetail: null })
      this.driverFor(id).start({ paneJustLaunched: true })
    } catch (error) {
      this.drivers.delete(id)
      if (inserted) {
        try {
          store.updateLoop(id, { state: 'stopped', pauseReason: null, pauseDetail: null })
        } catch {
          // the create error is the one worth surfacing
        }
      }
      await runtime.closeTerminalTab?.(launched.handle).catch(() => undefined)
      throw error
    }
    return this.publish(id, warnings)
  }

  async pause(loopId: string, _mode: 'after-iteration'): Promise<LoopSnapshot> {
    const loop = this.getOrThrow(loopId)
    if (isEnded(loop)) {
      fail('loop_invalid_transition', `Loop ${loopId} has already ended`)
    }
    if (loop.state === 'paused') {
      return this.snapshot(loop)
    }
    this.driverFor(loopId).requestPause()
    recordPauseRequest(this.deps.store, loop)
    return this.publish(loopId)
  }

  async resume(
    loopId: string,
    opts: { addIterations?: number; expectedRevision?: number } = {},
    caller?: LoopCaller
  ): Promise<LoopSnapshot> {
    if (this.getOrThrow(loopId).state === 'paused' && this.checkpointControls?.mustSettle(loopId)) {
      await this.checkpointControls.readyToRun(loopId)
    }
    const loop = this.getOrThrow(loopId)
    if (loop.state !== 'paused') {
      fail('loop_invalid_transition', `Loop ${loopId} is ${loop.state}, not paused`)
    }
    assertExpectedRevision(loop.revisions.action, opts.expectedRevision)
    this.deps.ownerDecisions?.assertMayResume(loopId)
    assertMayResumeLoop({ loop, caller, runtime: this.deps.runtime })
    const reviewed = reviewedAttempt(this.deps.store, loop)
    const patch = resumePatch(reviewed)
    if (loop.pauseReason === 'checkpoint-recovery') {
      patch.exploredThrough = this.checkpointControls?.exploredThrough(loopId)
    }
    if (opts.addIterations) {
      patch.config = withAddedIterations(loop, opts.addIterations)
      this.assertMayEdit(loop, patch.config, caller, { addsIterations: true, isEdit: false })
    }
    // nothing drives a paused loop, so whatever it still holds was left by a failure
    const { store, driverDeps } = this.deps
    recoverGoneWork({ ...driverDeps, store }, loop, {
      endedAt: this.now(),
      closesIterations: loop.config.adaptive !== undefined
    })
    this.agents.resuming(loop, caller, () => this.applyToLoop(loopId, patch, caller))
    this.driverFor(loopId).resume(reviewed)
    return this.publish(loopId)
  }

  async stop(loopId: string, mode: 'after-iteration' | 'now'): Promise<LoopSnapshot> {
    let loop = this.getOrThrow(loopId)
    if (isEnded(loop)) {
      fail('loop_invalid_transition', `Loop ${loopId} has already ended`)
    }
    this.deps.ownerDecisions?.supersede(loopId)
    if (loop.state === 'paused' && this.agents.hasOpenChange(loopId)) {
      // first, so an exit part-way leaves a paused loop to stop again and no agent nobody ends
      await this.agents.dropOpenChange(this.driverFor(loopId))
      loop = this.getOrThrow(loopId)
      if (isEnded(loop)) {
        return this.snapshot(loop)
      }
    }
    if (loop.state === 'paused') {
      this.deps.store.updateLoop(loopId, {
        state: 'stopped',
        pauseReason: null,
        pauseDetail: null,
        nextIterationAt: null
      })
      this.deps.driverDeps.ledger?.close(loopId)
    } else {
      this.driverFor(loopId).requestStop(mode)
      recordPauseRequest(this.deps.store, loop)
    }
    return this.publish(loopId)
  }

  async steer(loopId: string, text: string): Promise<LoopSnapshot> {
    this.getOpenOrThrow(loopId)
    this.deps.store.addSteerNote(loopId, text)
    return this.publish(loopId)
  }

  async edit(
    loopId: string,
    patch: LoopEditPatch,
    opts: { expectedRevision?: number } = {},
    caller?: LoopCaller
  ): Promise<LoopSnapshot> {
    let loop = this.getOpenOrThrow(loopId)
    assertExpectedRevision(loop.revisions.config, opts.expectedRevision)
    const config = editedLoopConfig(loop.config, patch)
    assertLoopSupported({ ...loop, config }, this.deps, loop.config)
    if (patch.done || patch.adaptive || patch.agents) {
      assertLoopJudgeable({ ...loop, config }, this.deps.isEvaluatorAvailable)
    }
    this.assertMayEdit(loop, config, caller, { isEdit: true })
    const checked = await this.agents.withFittingPlan(loop, config)
    if (checked !== loop) {
      loop = checked
      this.assertMayEdit(loop, config, caller, { isEdit: true })
    }
    const before = loop.revisions.config
    this.applyToLoop(loopId, { config, name: patch.name || loop.name }, caller, ({ revisions }) => {
      if (revisions.config !== before) {
        this.deps.ownerDecisions?.supersede(loopId)
      }
    })
    return this.publish(loopId)
  }

  async queue(loopId: string, op: QueueOp, caller?: LoopCaller): Promise<LoopSnapshot> {
    const loop = this.getOrThrow(loopId)
    if (loop.config.adaptive) {
      assertNotOwnAgent({ loop, caller, runtime: this.deps.runtime })
    }
    this.deps.store.applyQueueOp(loopId, op)
    return this.publish(loopId)
  }

  /** Attaches the loop to the tab hosting its agent PTY, which is where the rail renders. */
  async bindTab(loopId: string, tab: { tabId: string; paneKey: string }): Promise<LoopSnapshot> {
    const loop = this.getOrThrow(loopId)
    const { runtime } = this.deps
    if (typeof runtime.getTerminalHandleForPaneKey !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot resolve terminal panes')
    }
    const ptyId = resolvePane(runtime, tab.paneKey)?.ptyId
    if (!ptyId || ptyId !== loop.ptyId || !tab.paneKey.startsWith(`${tab.tabId}:`)) {
      fail('loop_invalid_transition', `Pane ${tab.paneKey} does not host loop ${loopId}'s agent`)
    }
    this.deps.store.updateLoop(loopId, { tabId: tab.tabId, paneKey: tab.paneKey, detached: false })
    return this.publish(loopId)
  }

  /** Marks the loop as tab-less so its next fresh session starts in a background terminal. */
  async detach(loopId: string): Promise<LoopSnapshot> {
    this.getOpenOrThrow(loopId)
    this.deps.store.updateLoop(loopId, { detached: true })
    return this.publish(loopId)
  }

  /**
   * Reveals the loop's background terminal in a tab and rebinds the rail to it. When that terminal
   * is gone, starts the agent in a new tab instead, so a kept-running loop stays reachable.
   */
  async openTab(loopId: string): Promise<LoopSnapshot> {
    const loop = this.getOpenOrThrow(loopId)
    const { runtime } = this.deps
    if (typeof runtime.getTerminalHandleForPaneKey !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot reveal a background terminal')
    }
    const handle = resolvePane(runtime, loop.paneKey)?.handle
    if (!loop.paneKey || !handle) {
      return this.reopenAgentTab(loop)
    }
    if (typeof runtime.focusTerminal !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot reveal a background terminal')
    }
    const focused = await runtime.focusTerminal(handle)
    return this.bindTab(loopId, { tabId: focused.tabId, paneKey: loop.paneKey })
  }

  /** Publishes the loop again after something outside the service changed what its snapshot shows. */
  refresh(loopId: string): LoopSnapshot {
    return this.publish(loopId)
  }

  /** Stops every driver without ending its loop, then closes the database. */
  async shutdown(): Promise<void> {
    await Promise.allSettled([...this.drivers.values()].map((driver) => driver.shutdown()))
    this.listeners.clear()
    this.deps.closeDatabase?.()
  }

  private budgetOf(loop: StoredLoop): LoopSnapshot['budget'] {
    const { ledger } = this.deps.driverDeps
    if (!ledger || !loop.config.adaptive) {
      return undefined
    }
    try {
      return loopBudgetSummary(loop, ledger.read(loop))
    } catch (error) {
      console.warn(`[loops] could not read the budget of loop ${loop.id}:`, error)
      return undefined
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private getOrThrow(loopId: string): StoredLoop {
    this.start()
    return this.deps.store.getLoop(loopId) ?? fail('loop_not_found', `Loop ${loopId} not found`)
  }

  private getOpenOrThrow(loopId: string): StoredLoop {
    const loop = this.getOrThrow(loopId)
    return isEnded(loop)
      ? fail('loop_invalid_transition', `Loop ${loopId} has already ended`)
      : loop
  }

  private assertMayEdit(
    loop: StoredLoop,
    after: LoopConfig,
    caller: LoopCaller | undefined,
    change: { isEdit: boolean; addsIterations?: boolean }
  ): void {
    assertMayEditLoop({
      loop,
      after,
      caller,
      ...change,
      runtime: this.deps.runtime,
      isIterationRunning: (this.drivers.get(loop.id)?.current() ?? null) !== null
    })
  }

  /**
   * Applies `patch` and, on an adaptive loop, records each limit it loosens with who asked. `follow`
   * joins the same transaction when there is a ledger.
   */
  private applyToLoop(
    loopId: string,
    patch: LoopPatch,
    caller: LoopCaller | undefined,
    follow?: (updated: StoredLoop) => void
  ): StoredLoop {
    const { store, driverDeps } = this.deps
    const apply = (): StoredLoop => {
      const updated = store.updateLoop(loopId, patch)
      follow?.(updated)
      return updated
    }
    return patch.config && driverDeps.ledger
      ? driverDeps.ledger.changeLimits(
          loopId,
          caller?.kind ?? 'unknown',
          () => this.getOrThrow(loopId),
          apply
        )
      : apply()
  }

  private async reopenAgentTab(loop: StoredLoop): Promise<LoopSnapshot> {
    if (typeof this.deps.runtime.launchAgentTerminal !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot launch an agent terminal')
    }
    const reopened = await this.driverFor(loop.id).reopenPane(() => this.agents.reopenTab(loop))
    if (!reopened) {
      fail('loop_invalid_transition', `Loop ${loop.id} is mid-iteration; open it once it settles`)
    }
    return this.publish(loop.id)
  }

  private pruneEndedIterations(): void {
    try {
      this.deps.store.pruneEndedLoopIterations()
    } catch (error) {
      console.warn('[loops] iteration retention failed:', error)
    }
  }

  private driverFor(loopId: string): LoopDriver {
    let driver = this.drivers.get(loopId)
    if (!driver) {
      driver = new LoopDriver(loopId, {
        ...this.deps.driverDeps,
        store: this.deps.store,
        runtime: this.deps.runtime,
        notify: this.deps.notify,
        changed: (id) => {
          this.publish(id)
        }
      })
      this.drivers.set(loopId, driver)
    }
    return driver
  }

  private publish(loopId: string, warnings?: string[]): LoopSnapshot {
    const loop = this.getOrThrow(loopId)
    const snapshot = this.snapshot(loop, warnings)
    if (isEnded(loop)) {
      this.drivers.delete(loopId)
      if (!this.pruned.has(loopId)) {
        this.pruned.add(loopId)
        this.pruneEndedIterations()
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch (error) {
        console.warn('[loops] change listener failed:', error)
      }
    }
    return snapshot
  }

  private snapshot(loop: StoredLoop, warnings?: string[]): LoopSnapshot {
    const ownerDecisions = this.deps.ownerDecisions?.view(loop.id)
    const budget = this.budgetOf(loop)
    return loopSnapshotOf({
      loop,
      store: this.deps.store,
      driver: this.drivers.get(loop.id),
      warnings,
      ...(ownerDecisions ? { ownerDecisions } : {}),
      ...(budget ? { budget } : {}),
      agents: this.agents.summary(loop),
      resultQuestion: this.deps.driverDeps.checkpoints?.checkpoints.openChoice(loop)
    })
  }
}
