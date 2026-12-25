import { isQueueItemScoped, queueClaimKey } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { BudgetPause } from '../../shared/fork-loops/loop-budget-allocation'
import type {
  IterationEvidence,
  IterationPhase,
  NeedsYouReason
} from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import {
  abortableSleep,
  awaitLaunchedAgent,
  errorMessage,
  interruptAgentTurn,
  nextIterationSlot,
  observeUntilSettled,
  relaunchLoopAgent,
  resolvePane
} from './loop-agent-session'
import type { LoopAttemptSpending } from './loop-attempt-spending'
import type { LoopPatch, StoredLoop } from './loop-database'
import { readHistory } from './loop-decision-input'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import { collectIterationEnding } from './loop-iteration-ending'
import { logIteration, skippedWallClockTicks } from './loop-iteration-evidence'
import { deliverIterationPrompt } from './loop-iteration-prompt'
import type { LoopObjectiveRunner } from './loop-objective-runner'
import { ATTEMPT_CLAIMS_REQUEST, recordPaidEnding } from './loop-paid-iteration'
import { claimQueueItem } from './loop-queue-claim'
import { observeWithinLimit } from './loop-turn-limit'

/** What one iteration needs from the driver, which keeps the loop's clock, holds and live phase. */
export type LoopIterationHost = {
  row(): StoredLoop
  commit(patch: LoopPatch, phase?: IterationPhase | null): StoredLoop
  accrue(): void
  /** Makes the stored iteration the live one, with a fresh abort signal. */
  begin(n: number, startedAt: number): void
  paneWatch(): {
    runtime: LoopDriverDeps['runtime']
    signal: AbortSignal
    pollMs: number | undefined
    sleep: LoopDriverDeps['sleep']
    onPhase(phase: IterationPhase): void
    onHoldStart(): void
    onHoldEnd(): void
  }
  wakeSignal(): AbortSignal
  /** Resolves when no reopened pane is still being launched. */
  paneReopened(): Promise<void> | null
  enterNeedsYou(reason: NeedsYouReason): void
  leaveNeedsYou(phase: IterationPhase): void
  isDisposed(): boolean
  isStoppingNow(): boolean
  hasLatest(): boolean
  /** The attempt's result, before the next decision reads it; null when nothing was judged. */
  setLatest(latest: IterationEvidence | null, ctx: IterationContext): void
  paying(): LoopAttemptSpending | null
  abandonIteration(): void
}

/** Runs one iteration of a loop at a time, and remembers how far the agent's session has got. */
export class LoopIterationRunner {
  private sessionUsed = false
  private preambleSent = false
  /** The loop launched this pane and has not prompted it yet, so its session has cost nothing. */
  private paneUnused = false

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps,
    private readonly host: LoopIterationHost,
    private readonly objective: LoopObjectiveRunner,
    private readonly now: () => number
  ) {}

  /** The loop's pane now holds a freshly launched agent. */
  paneReplaced(): void {
    this.sessionUsed = false
    this.preambleSent = false
    this.paneUnused = true
  }

  /** Answers why the budget refused, or null when the next decision may follow. */
  async run(
    freshSession: boolean,
    source: 'repeat' | { queueItemId: string },
    isRetry: boolean
  ): Promise<BudgetPause | null> {
    const { store } = this.deps
    let loop = this.host.row()
    const { n, attempt, reRun } = nextIterationSlot(store, this.loopId, loop, isRetry)
    const paying = this.host.paying()
    const refused = paying?.reserve(loop, { n, attempt }, isRetry, this.host.hasLatest())
    if (refused) {
      return refused
    }
    // claimed before the first await so a queue edit cannot land between the decision and the claim
    const item = claimQueueItem(store, this.loopId, source, isRetry || reRun)
    if (loop.config.promptSource.kind === 'queue' && item === null) {
      paying?.abandon()
      await (this.deps.sleep ?? abortableSleep)(this.deps.pollMs ?? 1000, this.host.wakeSignal())
      return null
    }
    await this.host.paneReopened()
    loop = this.host.row()
    const startedAt = this.now()
    store.insertIteration(this.loopId, {
      n,
      attempt,
      promptSent: '',
      startedAt,
      queueClaim: item && queueClaimKey(item)
    })
    this.host.begin(n, startedAt)
    const targets = await this.deps.targets(loop.worktreeId).catch(() => null)
    const ctx: IterationContext = {
      n,
      attempt,
      startedAt,
      loop,
      targets,
      before: null,
      usageBefore: null,
      error: null,
      objectiveStatus: [
        ...this.objective.workerStatus(),
        ...(paying && this.deps.attempts ? [ATTEMPT_CLAIMS_REQUEST] : [])
      ]
    }

    let pane = resolvePane(this.deps.runtime, loop.paneKey)
    if (!pane || isRetry || (freshSession && this.sessionUsed)) {
      this.host.commit({}, 'relaunching')
      try {
        const launched = await relaunchLoopAgent(this.deps.runtime, loop, pane)
        this.host.commit(
          { tabId: launched.tabId, paneKey: launched.paneKey, ptyId: launched.ptyId },
          'sending'
        )
        pane = { handle: launched.handle, ptyId: launched.ptyId }
        ctx.error = launched.closeError
        loop = this.host.row()
        ctx.loop = loop
        this.paneReplaced()
      } catch (error) {
        return this.endIteration(
          ctx,
          { kind: 'crashed', exitCode: null },
          { failure: errorMessage(error) }
        )
      }
      const ready = await awaitLaunchedAgent({
        pane,
        ...this.host.paneWatch(),
        now: this.now,
        onBlocked: (reason) => this.host.enterNeedsYou(reason),
        onUnblocked: () => this.host.leaveNeedsYou('sending')
      })
      if (ready !== 'ready') {
        return this.endIteration(ctx, {
          kind: ready === 'aborted' ? 'aborted' : 'crashed',
          exitCode: null
        })
      }
    }

    const freshForUsage = !this.sessionUsed
    const delivery = await deliverIterationPrompt({
      deps: this.deps,
      ctx,
      item,
      pane,
      includePreamble: !this.preambleSent,
      history: () => readHistory(this.deps, this.loopId),
      stopped: () => this.host.isDisposed(),
      ...(paying
        ? {
            payment: {
              dispatch: () => paying.dispatch(ctx.usageBefore, this.isPaneUnused()),
              notSent: () => paying.notSent()
            }
          }
        : {}),
      ...this.host.paneWatch()
    })
    if (delivery.kind === 'refused') {
      this.host.abandonIteration()
      this.host.setLatest(null, ctx)
      return delivery.pause
    }
    if (delivery.kind !== 'sent') {
      return this.endIteration(
        ctx,
        delivery.kind === 'aborted' ? { kind: 'aborted' } : { kind: 'crashed', exitCode: null },
        delivery.kind === 'failed' ? { failure: delivery.message } : {}
      )
    }
    const { sentAt } = delivery
    this.paneUnused = false
    paying?.followSession()
    this.sessionUsed = true
    this.preambleSent = true
    this.host.commit({}, 'working')

    const { settlement, isOverdue } = await observeWithinLimit({
      limitMs: paying?.activeLimitMs() ?? null,
      signal: this.host.paneWatch().signal,
      activeMs: () => {
        this.host.accrue()
        return paying?.activeMs() ?? 0
      },
      interrupt: () =>
        interruptAgentTurn(this.deps.runtime, this.deps.inputAttribution, pane.handle, this.now),
      sleep: this.deps.sleep,
      observe: (signal) =>
        observeUntilSettled({
          observer: this.deps.observer,
          pane,
          paneKey: () => this.host.row().paneKey ?? loop.paneKey ?? '',
          sentAt,
          ...this.host.paneWatch(),
          signal,
          onNeedsYou: (reason) => this.host.enterNeedsYou(reason),
          onResumed: () => this.host.leaveNeedsYou('working')
        })
    })
    if (this.host.isDisposed()) {
      return null
    }
    if (freshForUsage && !ctx.usageBefore) {
      ctx.usageBefore = { providerSessionId: '', costUsd: 0, totalTokens: 0 }
    }
    await this.endIteration(ctx, settlement, { paneHandle: pane.handle, isOverdue })
    if (isOverdue) {
      this.host.setLatest(null, ctx)
      return { reason: 'cap-time', detail: 'turn-did-not-stop' }
    }
    // an item whose evidence is its own stays in flight until that evidence passes
    if (item && settlement.kind === 'settled' && !isQueueItemScoped(this.host.row().config)) {
      store.setQueueItemState(this.loopId, item.id, 'done')
    }
    return null
  }

  private isPaneUnused(): boolean {
    return (
      this.paneUnused ||
      !this.deps.store.listIterations(this.loopId).some(({ promptSent }) => promptSent !== '')
    )
  }

  private async endIteration(
    ctx: IterationContext,
    settlement: IterationSettlement,
    options: { failure?: string; paneHandle?: string; isOverdue?: boolean } = {}
  ): Promise<null> {
    const { store, tools, ledger } = this.deps
    const { isOverdue = false, ...result } = options
    const ended = await collectIterationEnding({
      deps: this.deps,
      ctx,
      settlement,
      ...result,
      signal: this.host.paneWatch().signal,
      now: this.now,
      isStoppingNow: () => this.host.isStoppingNow(),
      isDisposed: () => this.host.isDisposed(),
      onPhase: (phase) => this.host.commit({}, phase)
    })
    if (!ended) {
      return null
    }
    const paying = this.host.paying()
    const spending = paying?.isPaying() ? paying : null
    const { paneKey, worktreeId, agent } = ctx.loop
    if (spending && paneKey && ctx.usageAfter === undefined) {
      ctx.usageAfter = await tools.readUsage(paneKey, worktreeId, agent)
      if (this.host.isDisposed()) {
        return null
      }
    }
    const { patch, latest } = ended
    this.host.setLatest(latest, ctx)
    this.objective.iterationEnded(ended.lastAssistantMessage)
    const row = this.host.row()
    const skippedTicks = skippedWallClockTicks(row, ctx.startedAt, patch.endedAt)
    if (spending && ledger) {
      this.host.accrue()
      const costUsd = recordPaidEnding({
        deps: { store, ledger, attempts: this.deps.attempts },
        spending,
        loop: row,
        ctx,
        ended,
        usage: ctx.usageAfter ?? null,
        skippedTicks,
        isTurnOver: settlement.kind !== 'aborted',
        isTimeKnown: !isOverdue
      })
      ended.evidence.costUsd = costUsd
      this.host.setLatest({ ...latest, costUsd }, ctx)
      this.host.commit({}, null)
    } else {
      const { costUsd } = ended.evidence
      store.updateIteration(this.loopId, ctx.n, ctx.attempt, patch)
      this.host.accrue()
      this.host.commit(
        {
          iterationsCompleted: latest.endReason === 'settled' ? ctx.n : row.iterationsCompleted,
          costUsd: costUsd === null ? row.costUsd : (row.costUsd ?? 0) + costUsd,
          skippedTicks: row.skippedTicks + skippedTicks,
          nextIterationAt: null
        },
        null
      )
      if (this.host.row().config.adaptive) {
        ledger?.adopt(this.loopId)
      }
    }
    await logIteration(ctx, ended.evidence, latest.endReason, skippedTicks)
    return null
  }
}
