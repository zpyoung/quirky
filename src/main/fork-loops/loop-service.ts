import { randomUUID } from 'node:crypto'
import type { IterationDetail } from '../../shared/fork-loops/api'
import {
  COMPETING_DONE_SIGNALS,
  hasCompetingDoneSignals,
  LoopConfigSchema,
  type LoopConfig,
  type LoopCreateInput,
  type LoopEditPatch,
  type LoopErrorCode,
  type LoopSnapshot,
  type QueueOp
} from '../../shared/fork-loops/loop-types'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import type { RuntimeTerminalFocus } from '../../shared/runtime-terminal-contracts'
import { CHECKPOINTS_NEED_OBJECTIVE } from '../../shared/fork-loops/loop-checkpoint-policy'
import { REFEREE_NEEDS_OBJECTIVE } from '../../shared/fork-loops/loop-referee'
import { relaunchAgentInNewTab, requireLaunchedTabIdentity } from './agent-session-relaunch'
import { LoopCheckpointControls } from './loop-checkpoint-controls'
import { LoopStoreError, type LoopPatch, type StoredLoop } from './loop-database'
import { resolvePane } from './loop-agent-session'
import { LoopDriver, type LoopDriverDeps, type LoopDriverRuntime } from './loop-driver'
import { isLoopEvaluatorAvailable } from './loop-evaluator'
import type { LoopHandoffRecord } from './loop-handoff-records'
import type { LoopRefereeAdvice } from './loop-referee-records'
import { ensureLoopNotesFile } from './loop-notes-file'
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

function manifestOf(
  handoffs: readonly LoopHandoffRecord[],
  { n, attempt }: LoopAttempt
): Pick<IterationDetail, 'handoff'> {
  const record = handoffs.find((entry) => entry.n === n && entry.attempt === attempt)
  return record ? { handoff: record.manifest } : {}
}

function adviceOf(
  advice: readonly LoopRefereeAdvice[],
  { n, attempt }: LoopAttempt
): Pick<IterationDetail, 'referee'> {
  const latest = advice.findLast((entry) => entry.n === n && entry.attempt === attempt)
  return latest ? { referee: latest.record } : {}
}

function slugFor(name: string, id: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `${base || 'loop'}-${id.slice(0, 8)}`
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

  constructor(private readonly deps: LoopServiceDeps) {
    const { store, driverDeps } = deps
    this.checkpointControls = driverDeps.checkpoints
      ? new LoopCheckpointControls({
          loops: store,
          recording: driverDeps.checkpoints,
          isDriving: (loopId) => this.drivers.get(loopId)?.isRunning() ?? false,
          publish: (loopId) => {
            this.publish(loopId)
          }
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
    const { store } = this.deps
    this.pruneEndedIterations()
    const endedAt = this.now()
    for (const loop of store.listLoops()) {
      if (loop.state !== 'running' && loop.state !== 'needs-you') {
        continue
      }
      for (const row of store.listIterations(loop.id)) {
        if (row.endedAt === null) {
          store.updateIteration(loop.id, row.n, row.attempt, { endedAt, endReason: 'interrupted' })
        }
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
  listIterations(loopId: string, opts: { limit?: number } = {}): IterationDetail[] {
    this.getOrThrow(loopId)
    const details: IterationDetail[] = []
    const { driverDeps } = this.deps
    const handoffs = driverDeps.handoffs.records.list(loopId)
    const advice = driverDeps.referee?.records.list(loopId) ?? []
    for (const row of this.deps.store.listIterations(loopId, { ...opts, finishedOnly: true })) {
      if (row.endedAt === null || row.endReason === null) {
        continue
      }
      details.push({
        n: row.n,
        attempt: row.attempt,
        startedAt: row.startedAt,
        endedAt: row.endedAt,
        endReason: row.endReason,
        check: row.check,
        evaluator: row.evaluator,
        diff: row.diff,
        treeBefore: row.treeBefore,
        treeAfter: row.treeAfter,
        costUsd: row.costUsd,
        markers: row.markers,
        protectedPathHits: row.protectedPathHits,
        checkpointCommit: row.checkpointCommit,
        ...(row.queueClaim === null ? {} : { queueClaim: row.queueClaim }),
        outputTail: row.outputTail,
        ...manifestOf(handoffs, row),
        ...adviceOf(advice, row)
      })
    }
    return details
  }

  async create(input: LoopCreateInput): Promise<LoopSnapshot> {
    this.start()
    const { store, runtime, driverDeps } = this.deps
    if (typeof runtime.launchAgentTerminal !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot launch an agent terminal')
    }
    const targets = await driverDeps.targets(input.worktreeId)
    this.validateConfig(input.agent, input.config)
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
    return this.publish(loopId)
  }

  async resume(loopId: string, opts: { addIterations?: number } = {}): Promise<LoopSnapshot> {
    if (this.getOrThrow(loopId).state === 'paused' && this.checkpointControls?.mustSettle(loopId)) {
      await this.checkpointControls.readyToRun(loopId)
    }
    const loop = this.getOrThrow(loopId)
    if (loop.state !== 'paused') {
      fail('loop_invalid_transition', `Loop ${loopId} is ${loop.state}, not paused`)
    }
    const patch: LoopPatch = { state: 'running', pauseReason: null, pauseDetail: null }
    const reviewed =
      loop.pauseReason === 'protected-path'
        ? (this.deps.store.listIterations(loopId, { limit: 1 }).at(-1) ?? null)
        : null
    if (reviewed) {
      patch.reviewedHitsThrough = reviewed.n
    }
    if (loop.pauseReason === 'checkpoint-recovery') {
      patch.exploredThrough = this.checkpointControls?.exploredThrough(loopId)
    }
    if (opts.addIterations) {
      const base = Math.max(loop.config.caps.maxIterations ?? 0, loop.iterationsCompleted)
      patch.config = {
        ...loop.config,
        caps: { ...loop.config.caps, maxIterations: base + opts.addIterations }
      }
    }
    this.deps.store.updateLoop(loopId, patch)
    this.driverFor(loopId).resume(reviewed)
    return this.publish(loopId)
  }

  async stop(loopId: string, mode: 'after-iteration' | 'now'): Promise<LoopSnapshot> {
    const loop = this.getOrThrow(loopId)
    if (isEnded(loop)) {
      fail('loop_invalid_transition', `Loop ${loopId} has already ended`)
    }
    if (loop.state === 'paused') {
      this.deps.store.updateLoop(loopId, {
        state: 'stopped',
        pauseReason: null,
        pauseDetail: null,
        nextIterationAt: null
      })
    } else {
      this.driverFor(loopId).requestStop(mode)
    }
    return this.publish(loopId)
  }

  async steer(loopId: string, text: string): Promise<LoopSnapshot> {
    this.getOpenOrThrow(loopId)
    this.deps.store.addSteerNote(loopId, text)
    return this.publish(loopId)
  }

  async edit(loopId: string, patch: LoopEditPatch): Promise<LoopSnapshot> {
    const loop = this.getOpenOrThrow(loopId)
    const { name, ...configPatch } = patch
    const {
      adaptive = loop.config.adaptive,
      checkpoints = loop.config.checkpoints,
      handoff = loop.config.handoff,
      referee = loop.config.referee
    } = patch
    if (patch.checkpoints && !adaptive) {
      fail('loop_invalid_transition', CHECKPOINTS_NEED_OBJECTIVE)
    }
    if (patch.referee && !adaptive) {
      fail('loop_invalid_transition', REFEREE_NEEDS_OBJECTIVE)
    }
    const config = LoopConfigSchema.parse({
      ...loop.config,
      ...configPatch,
      adaptive: adaptive ?? undefined,
      checkpoints: (adaptive && checkpoints) || undefined,
      handoff: handoff ?? undefined,
      referee: (adaptive && referee) || undefined
    })
    if (configPatch.done || patch.adaptive || patch.checkpoints) {
      this.validateConfig(loop.agent, config)
    }
    this.deps.store.updateLoop(loopId, { config, ...(name ? { name } : {}) })
    return this.publish(loopId)
  }

  async queue(loopId: string, op: QueueOp): Promise<LoopSnapshot> {
    this.getOrThrow(loopId)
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

  /** Stops every driver without ending its loop, then closes the database. */
  async shutdown(): Promise<void> {
    await Promise.allSettled([...this.drivers.values()].map((driver) => driver.shutdown()))
    this.listeners.clear()
    this.deps.closeDatabase?.()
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

  private validateConfig(agent: LoopCreateInput['agent'], config: LoopConfig): void {
    if (hasCompetingDoneSignals(config)) {
      fail('loop_invalid_transition', COMPETING_DONE_SIGNALS)
    }
    if (config.checkpoints && !this.checkpointControls) {
      fail('loop_checkpoint_unavailable', 'This host does not keep loop checkpoints')
    }
    const objective = config.adaptive?.objective
    const evaluates =
      config.done.evaluator !== undefined ||
      (objective?.kind === 'complete' &&
        objective.signals.some((signal) => signal.probe.kind === 'evaluator'))
    const available = this.deps.isEvaluatorAvailable ?? isLoopEvaluatorAvailable
    if (evaluates && !available(agent)) {
      fail('loop_evaluator_unavailable', `No evaluator CLI is installed for ${agent}`)
    }
  }

  private async reopenAgentTab(loop: StoredLoop): Promise<LoopSnapshot> {
    const { runtime, store } = this.deps
    if (typeof runtime.launchAgentTerminal !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot launch an agent terminal')
    }
    const reopened = await this.driverFor(loop.id).reopenPane(async () => {
      const tab = await relaunchAgentInNewTab(runtime, {
        worktreeId: loop.worktreeId,
        previousHandle: null,
        agent: loop.agent,
        title: loop.name,
        ...(loop.launchOverrides ? { launchOverrides: loop.launchOverrides } : {})
      })
      try {
        store.updateLoop(loop.id, {
          tabId: tab.tabId,
          paneKey: tab.paneKey,
          ptyId: tab.ptyId,
          detached: false
        })
      } catch (error) {
        await runtime.closeTerminalTab?.(tab.handle).catch(() => undefined)
        throw error
      }
    })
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
    return loopSnapshotOf({
      loop,
      store: this.deps.store,
      driver: this.drivers.get(loop.id),
      warnings
    })
  }
}
