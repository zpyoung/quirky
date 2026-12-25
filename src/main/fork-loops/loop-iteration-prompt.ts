import type { BudgetPause } from '../../shared/fork-loops/loop-budget-allocation'
import { composeIterationPrompt } from '../../shared/fork-loops/loop-prompt'
import type { IterationPhase, IterationRecord } from '../../shared/fork-loops/loop-types'
import {
  abortableSleep,
  errorMessage,
  LoopAgentAwaitingUserError,
  LoopPromptOutcomeUnknownError,
  LoopUserInputDuringSendError,
  sendAgentPrompt
} from './loop-agent-session'
import type { IterationSettlement } from './iteration-observer'
import type { QueueItem, StoredLoop } from './loop-database'
import type { IterationContext, LoopDriverDeps, PaneRef } from './loop-driver-types'
import { uncheckedSince } from './loop-iteration-evidence'
import { loopNotesPath } from './loop-notes-file'
import { isUserTyping, readAgentActivity, waitForInputIdle } from './loop-pane-activity'

// each retry snapshots the working tree again, so an open dialog is not polled every second
const OPEN_DIALOG_RETRY_MS = 5_000

/** The prompt for one iteration: the queue item or repeated body plus the carried-over evidence. */
export function composeLoopPrompt(args: {
  loop: StoredLoop
  ctx: IterationContext
  item: QueueItem | null
  notes: string[]
  history: IterationRecord[]
  includePreamble: boolean
  codePaths?: string
}): string {
  const { loop, ctx, item, notes, history } = args
  const { config } = loop
  const body = item?.body ?? (config.promptSource.kind === 'repeat' ? config.promptSource.body : '')
  return composeIterationPrompt({
    loop: config,
    iteration: ctx.n,
    maxIterations: config.caps.maxIterations ?? null,
    previousCheck: history.at(-1)?.check ?? null,
    ...(ctx.objectiveStatus ? { objectiveStatus: ctx.objectiveStatus } : {}),
    steerNotes: notes,
    ...(args.codePaths === undefined ? {} : { codePaths: args.codePaths }),
    body,
    notesPath: ctx.targets
      ? loopNotesPath(ctx.targets.workspace, loop.slug)
      : `.quirky/loops/${loop.slug}/notes.md`,
    includePreamble: args.includePreamble
  })
}

export type PromptDelivery =
  | { kind: 'sent'; sentAt: number }
  | { kind: 'aborted' }
  | { kind: 'failed'; message: string }
  /** The budget refused at the last moment, so nothing was written. */
  | { kind: 'refused'; pause: BudgetPause }
  | { kind: 'unconfirmed'; message: string }

/** An adaptive loop's hold on its budget, taken right before the prompt is written. */
export type PromptPayment = {
  dispatch(): BudgetPause | null
  notSent(): void
}

/** How an iteration ended: what the observer saw, or a send whose outcome is unknown. */
export type IterationOutcome = IterationSettlement | { kind: 'unconfirmed' }

export function unsentOutcome(
  delivery: Exclude<PromptDelivery, { kind: 'sent' | 'refused' }>
): IterationOutcome {
  if (delivery.kind === 'failed') {
    return { kind: 'crashed', exitCode: null }
  }
  return { kind: delivery.kind }
}

/**
 * Waits for the user and agent to go idle, then writes the iteration prompt. A write refused before
 * any byte, because the user typed after the idle check or the agent shows a dialog, returns its
 * steer notes and waits again; any other send failure also returns them so the next send carries them.
 * The loop needs the user for as long as such a dialog holds the prompt back.
 */
export async function deliverIterationPrompt(args: {
  deps: LoopDriverDeps
  ctx: IterationContext
  item: QueueItem | null
  pane: PaneRef
  includePreamble: boolean
  history(): IterationRecord[]
  signal: AbortSignal
  stopped(): boolean
  onPhase(phase: IterationPhase): void
  payment?: PromptPayment
  /** Runs once the prompt is saved and before any of it reaches the agent. */
  onSending?(): Promise<void>
  onNeedsYou(): void
  onResumed(phase: IterationPhase): void
}): Promise<PromptDelivery> {
  const { deps, ctx, item, pane, signal } = args
  const { loop } = ctx
  const now = (): number => deps.now?.() ?? Date.now()
  let baseline = loop.flowBaseline
  let needsYou = false
  const setNeedsYou = (next: boolean, resumedIn: IterationPhase = 'sending'): void => {
    if (next !== needsYou) {
      needsYou = next
      if (next) {
        args.onNeedsYou()
      } else {
        args.onResumed(resumedIn)
      }
    }
  }
  for (;;) {
    let dialogOpen = false
    ctx.before = ctx.targets ? await deps.tools.snapshotTree(ctx.targets.workspace) : null
    if (loop.config.flowQueries && baseline === null && ctx.before?.headSha) {
      baseline = ctx.before.headSha
      deps.store.updateLoop(loop.id, { flowBaseline: baseline })
    }
    const codePaths = loop.config.flowQueries
      ? await deps.flowQueries?.({ loop, baseline, signal })
      : undefined
    if (codePaths !== undefined && (signal.aborted || args.stopped())) {
      return { kind: 'aborted' }
    }
    ctx.usageBefore = loop.paneKey
      ? await deps.tools.readUsage(loop.paneKey, loop.worktreeId, loop.agent)
      : null
    const idleAt = now()
    if (!isUserTyping(deps, loop.paneKey) && readAgentActivity(deps, loop.paneKey) === 'idle') {
      const refused = args.payment?.dispatch()
      if (refused) {
        setNeedsYou(false)
        return { kind: 'refused', pause: refused }
      }
      const notes = deps.store.takePendingSteerNotes(loop.id, ctx.n).map((note) => note.body)
      const prompt = composeLoopPrompt({
        loop,
        ctx,
        item,
        notes,
        history: args.history(),
        includePreamble: args.includePreamble,
        ...(codePaths === undefined ? {} : { codePaths })
      })
      ctx.promptSent = prompt
      const sentAt = now()
      deps.store.updateIteration(loop.id, ctx.n, ctx.attempt, {
        promptSent: prompt,
        treeBefore: ctx.before?.treeId ?? null
      })
      if (loop.config.adaptive) {
        ctx.uncheckedSince = uncheckedSince(deps.store.listIterations(loop.id))
      }
      try {
        await args.onSending?.()
        await sendAgentPrompt(deps.runtime, deps.inputAttribution, pane, prompt, now, idleAt)
        setNeedsYou(false)
        return { kind: 'sent', sentAt }
      } catch (error) {
        for (const body of notes) {
          deps.store.addSteerNote(loop.id, body)
        }
        const isUnknown = error instanceof LoopPromptOutcomeUnknownError
        if (!isUnknown) {
          args.payment?.notSent()
          deps.store.updateIteration(loop.id, ctx.n, ctx.attempt, { promptSent: '' })
        }
        dialogOpen = error instanceof LoopAgentAwaitingUserError
        if (!dialogOpen && !(error instanceof LoopUserInputDuringSendError)) {
          setNeedsYou(false)
          if (isUnknown) {
            return { kind: 'unconfirmed', message: error.message }
          }
          return { kind: 'failed', message: errorMessage(error) }
        }
      }
      if (signal.aborted || args.stopped()) {
        return { kind: 'aborted' }
      }
    }
    if (dialogOpen) {
      setNeedsYou(true)
      await (deps.sleep ?? abortableSleep)(OPEN_DIALOG_RETRY_MS, signal)
    } else if (!needsYou) {
      args.onPhase('waiting')
    }
    const idle = await waitForInputIdle(deps, loop.paneKey, signal, args.stopped, (activity) => {
      // an idle reading does not clear a refused write; only the next write tells
      if (activity !== 'idle') {
        // a budget doesn't charge the loop for the turn the user's answer started
        setNeedsYou(activity === 'awaiting-user', args.payment ? 'waiting' : 'sending')
      }
    })
    if (!idle) {
      return { kind: 'aborted' }
    }
    if (!needsYou) {
      args.onPhase('sending')
    }
  }
}
