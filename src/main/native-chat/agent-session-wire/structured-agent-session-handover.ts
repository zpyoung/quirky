// Handing one accepted message to the provider: two commits around a provider call that runs
// outside the session's serialize, so a send is accepted while the call is in flight.

import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../shared/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session-execution-options'
import type { StructuredAgentSessionRanRecorder } from './structured-agent-session-ran-options'
import { isAgentSessionOptionRejectedError } from './structured-agent-session-option-error'
import { abortSignalReason } from '../../../shared/abort-signal-reason'
import type { StructuredAgentSessionAcquireAborts } from './structured-agent-session-acquire-aborts'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { DISPATCH_DOUBT_PERSISTENCE_FAILED } from '../agent-session-journal/journal-dispatch-doubt-reasons'
import { contextStructuredAgentSessionCurrentWork } from './structured-agent-session-current-work'
import type { AgentSessionDispatchOutcome } from './structured-agent-session-adapter'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import {
  handOverStructuredAgentSessionCommand,
  structuredAgentSessionHandoverOrigin,
  type StructuredAgentSessionCommandHandoverContext
} from './structured-agent-session-command-turn'
import type { StructuredAgentSessionDeliveryOrder } from './structured-agent-session-delivery-order'
import { spendCarriedContext } from './structured-agent-session-carried-context'
import { carriedStoppedHistory } from './structured-agent-session-stopped-history-selection'
import { withStoppedHistory } from '../../../shared/agent-session-stopped-history'
import {
  beginStructuredAgentSessionHandover,
  whileStructuredAgentSessionHandingOver
} from './structured-agent-session-handing-over'
import {
  attachHarnessHandoff,
  commandsForSend,
  isConversationalHandoffSend,
  type AttachedHarnessHandoff,
  type HarnessHandoffDelivery
} from '../harness-switch/harness-switch-handoff-delivery'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import { attachConsultContext, type AttachedConsultContext } from '../consult/consult-lead-delivery'
import type {
  NativeChatSkillEngine,
  SharedSkillLaunch,
  SharedSkillUse
} from '../../../shared/native-chat-shared-skills'
import { translateSharedSkillSend } from '../shared-skills/shared-skill-send'
import { pickedSkillUseItems, type SkillUseLedger } from './structured-agent-session-shared-skills'
import { isWorkspaceRestoreWaitTimeoutError } from '../checkpoints/rewind-checkpoint-workspace-scope'
import { botReviewHandoverFence, isAvatarSession } from '../../avatar/avatar-launch-binding'
import { withAvatarQueuedReplyContext } from '../../avatar/avatar-queued-reply-context'
import { attachFreshStartToSend, type AttachFreshStart } from '../fresh-start/fresh-start-delivery'
import {
  attachFileChangeNoteToSend,
  type AttachedFileChangeNote,
  type AttachFileChangeNote
} from '../turn-review/snapshots/file-change-note'

/** What a handover reads of the unified skill catalog: the chat's skills, its engine's own `/`
 *  list, the same list merged for clients, and the turn ledger a skill's use is recorded in. */
export type AgentSessionHandoverSharedSkills = {
  engine: (sessionId: string) => NativeChatSkillEngine | undefined
  launch: (sessionId: string) => SharedSkillLaunch | undefined
  engineCommands: (sessionId: string) => AgentSessionSlashCommand[] | undefined
  commands: (sessionId: string) => AgentSessionSlashCommand[] | undefined
  ledger: SkillUseLedger
}

export type AgentSessionHandoverContext = StructuredAgentSessionCommandHandoverContext & {
  /** Translates skills a message picked into what its engine understands; absent, the body goes
   *  as written. */
  sharedSkills?: AgentSessionHandoverSharedSkills
  acquireAborts?: Pick<StructuredAgentSessionAcquireAborts, 'begin'>
  deliveryOrder?: StructuredAgentSessionDeliveryOrder
  workChanged?: () => void
  /** A message the agent took: a chat keeps, where it has none saved, the options it ran. */
  recordRanOptions?: ReturnType<StructuredAgentSessionRanRecorder>
  /** Delivers the handoff a harness switch owes the chat's next send; absent, none is delivered. */
  harnessHandoff?: HarnessHandoffDelivery
  /** Snapshots the workspace before a new top-level turn so a rewind can restore its files, and
   *  waits out a file rewind still writing this workspace. `skipSnapshot` only waits. Resolves with
   *  a release run once the send has settled; until then a file rewind counts it as busy. */
  captureTurnBaseline?: (
    clientMessageId: string,
    signal?: AbortSignal,
    skipSnapshot?: boolean
  ) => Promise<(() => void) | void>
  /** Null, at once, for a chat that takes no turn snapshot. Otherwise resolves before the send may
   *  be dispatched, with a call that drops the tree should the send never reach the agent. */
  captureTurnStart?: (clientMessageId: string, signal?: AbortSignal) => Promise<() => void> | null
  attachFileChangeNote?: AttachFileChangeNote
  attachFreshStart?: AttachFreshStart
}

/** A handover whose pending row and abort handle are committed: the provider call runs outside the
 *  session's serialize and answers with the commit that resolves it. */
export type StructuredAgentSessionPendingHandover = {
  dispatch: () => Promise<() => Promise<void>>
  release?: () => void
}

/**
 * Hands one queued submission to the provider. The `dispatch{pending}` row goes first: a crash
 * after it leaves a message in doubt, never one that reads as queued and so provably unwritten.
 * The abort handle a Stop reaches the call by is begun before that row, in the same step, so no
 * Stop falls between them. Null when the handover finished in this step (a command, a lost body).
 */
export async function beginSubmissionHandover(
  ctx: AgentSessionHandoverContext,
  submission: AgentJournalSubmission,
  /** Whether the child the row was written for is still the one to call. */
  stillCurrent: () => boolean
): Promise<StructuredAgentSessionPendingHandover | null> {
  const { clientMessageId } = submission
  const reviewIsCurrent = botReviewHandoverFence(ctx.sessionId)
  if (reviewIsCurrent?.() === false) {
    await resolveHandover(ctx, clientMessageId, cancelledDispatch())
    return null
  }
  const body = ctx.journal.itemBody(agentJournalSubmissionKey(clientMessageId))
  if (body?.kind !== 'message') {
    await ctx.journal.resolveDispatch({
      clientMessageId,
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('hostFault'), { surface: 'rejection' }),
      fence: ctx.fence
    })
    return null
  }
  if (body.command) {
    await whileStructuredAgentSessionHandingOver(
      ctx.journal,
      clientMessageId,
      async () => handOverStructuredAgentSessionCommand(ctx, submission, body),
      ctx.workChanged
    )
    return null
  }
  // The message joins the turn the child it goes to is running, a steer, or opens its own; never a
  // turn an ended generation left. A new turn carries the stopped messages owed to the agent, named
  // on this same row before anything is written.
  const turnScope = contextStructuredAgentSessionCurrentWork(ctx).turnScope()
  const carried = carriedStoppedHistory(ctx, turnScope, submission, body)
  const release = ctx.deliveryOrder?.activateSend(ctx.sessionId, clientMessageId)
  // The pending row precedes the adapter's own report of which sends it holds.
  const released = beginStructuredAgentSessionHandover(
    ctx.journal,
    clientMessageId,
    ctx.workChanged
  )
  const attempt = ctx.acquireAborts?.begin(ctx.sessionId, true)
  try {
    await ctx.journal.resolveDispatch({
      clientMessageId,
      state: 'pending',
      fence: ctx.fence,
      turnScope,
      ...(carried ? { carries: carried.covers } : {})
    })
  } catch (error) {
    released()
    release?.()
    attempt?.end()
    throw error
  }
  // The handover row's instant on the host clock; the turn this dispatch opens records it so the
  // live counter never re-anchors at turn-open.
  const requestedAt = structuredAgentSessionHandoverOrigin(ctx.journal, submission)
  return {
    release: () => {
      released()
      release?.()
    },
    dispatch: async () => {
      let outcome: AgentSessionDispatchOutcome | null = null
      let handoff: AttachedHarnessHandoff | null = null
      let consult: AttachedConsultContext | null = null
      let note: AttachedFileChangeNote | null = null
      let freshStart: Awaited<ReturnType<typeof attachFreshStartToSend>> = null
      let pickedSkills: SharedSkillUse[] = []
      let releaseBaseline: (() => void) | undefined
      let discardTurnStart: (() => void) | undefined
      try {
        if (!attempt?.signal.aborted && stillCurrent()) {
          const baseline = await captureTurnBaselineBeforeDispatch(
            ctx,
            clientMessageId,
            attempt?.signal,
            turnScope.kind !== 'thread'
          )
          outcome = baseline.outcome
          releaseBaseline = baseline.release
        }
        // A message sent into a running turn keeps the tree that turn started from.
        if (!outcome && turnScope.kind === 'thread' && !attempt?.signal.aborted && stillCurrent()) {
          const taking = ctx.captureTurnStart?.(clientMessageId, attempt?.signal)
          if (taking) {
            discardTurnStart = await taking
          }
        }
        if (!outcome && attempt?.signal.aborted) {
          outcome = cancelledDispatch()
        } else if (!outcome && stillCurrent()) {
          // A child gone since the row: its end settles the row, and nothing reaches the wire.
          const translated = translateSkillsForDelivery(ctx, body, carried !== null)
          pickedSkills = translated.used
          ctx.sharedSkills?.ledger.recordPicked(
            ctx.sessionId,
            turnScope,
            pickedSkills.map((skill) => skill.path)
          )
          const delivered = carried
            ? withStoppedHistory(translated.body, carried.messages)
            : translated.body
          consult = translated.runsAsSlashCommand
            ? null
            : attachConsultContext(ctx, translated.body, delivered, submission)
          note = translated.runsAsSlashCommand
            ? null
            : attachFileChangeNoteToSend(
                ctx.attachFileChangeNote,
                ctx.sessionId,
                translated.body,
                consult?.body ?? delivered
              )
          const prefixed = note?.body ?? consult?.body ?? delivered
          handoff = translated.runsAsSlashCommand
            ? null
            : await attachHarnessHandoff(
                ctx,
                agentJournalSubmissionKey(clientMessageId),
                translated.body,
                prefixed
              ).catch(() => null)
          freshStart = translated.runsAsSlashCommand
            ? null
            : await attachFreshStartToSend(
                ctx.attachFreshStart,
                ctx.sessionId,
                clientMessageId,
                commandsForSend(ctx),
                translated.body,
                handoff?.body ?? prefixed
              )
          const composed =
            freshStart && 'body' in freshStart ? freshStart.body : (handoff?.body ?? prefixed)
          outcome =
            reviewIsCurrent?.() === false || attempt?.signal.aborted
              ? cancelledDispatch()
              : freshStart && 'rejected' in freshStart
                ? freshStart.rejected
                : await dispatchSafely(
                    ctx,
                    clientMessageId,
                    !translated.runsAsSlashCommand && isAvatarSession(ctx.sessionId)
                      ? withAvatarQueuedReplyContext(ctx.journal, submission, composed)
                      : composed,
                    requestedAt,
                    submission.options,
                    attempt?.signal,
                    objectiveContinuationOf(ctx.journal, submission)
                  )
        }
      } finally {
        attempt?.end()
        if (outcome?.state !== 'accepted' && outcome?.state !== 'admitted') {
          releaseBaseline?.()
          // in doubt, the agent may still open the turn this send names
          if (outcome?.state !== 'unknown') {
            discardTurnStart?.()
          }
        }
      }
      return async () => {
        try {
          await resolveHandover(ctx, clientMessageId, outcome)
        } finally {
          releaseBaseline?.()
        }
        if (outcome?.state === 'accepted' || outcome?.state === 'admitted') {
          const fileNote = note
          await spendCarriedContext(ctx.journal, clientMessageId, [
            ...(freshStart && 'markSent' in freshStart ? [freshStart] : []),
            ...(handoff ? [handoff] : []),
            ...(consult ? [consult] : []),
            ...(fileNote ? [{ markSent: () => fileNote.markSent().catch(() => undefined) }] : [])
          ])
          await recordPickedSkills(ctx, clientMessageId, turnScope, pickedSkills)
          await ctx.recordRanOptions?.({
            message: submission.options,
            executed: outcome.ranOptions
          })
        }
      }
    }
  }
}

/** The body the engine receives: picked skills handed over the way the engine can run them. The
 *  stopped history and a harness handoff are put ahead of it afterwards, so a slash command is
 *  only kept when nothing will precede it. */
function translateSkillsForDelivery(
  ctx: AgentSessionHandoverContext,
  body: AgentJournalMessageItem,
  carriesStoppedHistory: boolean
): { body: AgentJournalMessageItem; used: SharedSkillUse[]; runsAsSlashCommand?: true } {
  const skills = ctx.sharedSkills
  const engine = skills?.engine(ctx.sessionId)
  if (!skills || !engine || !body.skills || body.skills.length === 0) {
    return { body, used: [] }
  }
  const handoffAttaches =
    ctx.record()?.pendingHandoff !== undefined &&
    ctx.harnessHandoff !== undefined &&
    isConversationalHandoffSend(body, skills.commands(ctx.sessionId))
  return translateSharedSkillSend({
    engine,
    body,
    launch: skills.launch(ctx.sessionId),
    engineCommands: skills.engineCommands(ctx.sessionId) ?? null,
    mustPrependContext: carriesStoppedHistory || handoffAttaches
  })
}

/** One `skill-use` row per skill the message picked, written once the engine took the message.
 *  The row is the owner's record, so a failed write never fails the handover. */
async function recordPickedSkills(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  turnScope: AgentJournalTurnScope,
  used: readonly SharedSkillUse[]
): Promise<void> {
  for (const { identity, body } of pickedSkillUseItems(clientMessageId, used)) {
    await ctx.journal
      .appendItem(identity, body, { fence: ctx.fence, turnScope })
      .catch(() => undefined)
  }
}

async function resolveHandover(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  outcome: AgentSessionDispatchOutcome | null
): Promise<void> {
  // An admission needs no dispatch row: the submission is already pending.
  if (!outcome || outcome.state === 'admitted') {
    return
  }
  try {
    await ctx.journal.resolveDispatch(
      outcome.state === 'accepted'
        ? {
            clientMessageId,
            state: 'accepted',
            providerIdentity: outcome.providerIdentity,
            fence: ctx.fence
          }
        : outcome.state === 'rejected'
          ? {
              clientMessageId,
              state: 'rejected',
              reason: outcome.reason,
              rejection: outcome.rejection,
              ...(outcome.answeredInTurn ? { answeredInTurn: outcome.answeredInTurn } : {}),
              fence: ctx.fence
            }
          : { clientMessageId, state: 'unknown', reason: outcome.reason, fence: ctx.fence }
    )
  } catch (error) {
    // A failed resolution must not strand a pending row; an unknown result is
    // explicitly replayable.
    try {
      await ctx.journal.resolveDispatch({
        clientMessageId,
        state: 'unknown',
        reason: DISPATCH_DOUBT_PERSISTENCE_FAILED,
        fence: ctx.fence
      })
    } catch {
      // Nothing further to record; the pending row is settled on the next open.
    }
    throw error
  }
}

/** A thrown adapter error is indistinguishable from a lost reply, so it settles as `unknown`, never
 *  replayed. Only a child that proved its start is handed anything, so a start that fails leaves its
 *  messages unsent instead (the delivery loop's barrier); an adapter that knows a write never
 *  happened answers `rejected`. */
/** Trusted same-objective continuation: only a submission whose server-derived
 *  `continuationOf` names the latest originating submission qualifies — the most
 *  recent non-rejected submission other than this one. The field is derived at
 *  admission by performSend from the verified usage-limit continuation, never from
 *  client input, so sender identity alone (agent mentions, peer consults), queued
 *  person cards, commands and source-less host sends such as check corrections
 *  never qualify; a superseded request's continuation fails the latest check here
 *  and the receiving controller rechecks objective currency again at write time. */
function objectiveContinuationOf(
  journal: { submissions(): readonly AgentJournalSubmission[] },
  submission: AgentJournalSubmission
): boolean {
  const target = submission.continuationOf
  if (!target || target === submission.clientMessageId) {
    return false
  }
  const entries = journal.submissions()
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!
    if (
      entry.clientMessageId === submission.clientMessageId ||
      entry.dispatchState === 'rejected'
    ) {
      continue
    }
    return entry.clientMessageId === target
  }
  return false
}

async function dispatchSafely(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  body: AgentJournalMessageItem,
  requestedAt: number,
  executionOptions: AgentSessionExecutionOptions | undefined,
  signal?: AbortSignal,
  objectiveContinuation?: boolean
): Promise<AgentSessionDispatchOutcome> {
  try {
    const outcome = await ctx.adapter.dispatch({
      sessionId: ctx.sessionId,
      clientMessageId,
      body,
      ...(executionOptions ? { executionOptions } : {}),
      ...(signal ? { signal } : {}),
      fence: ctx.fence,
      ...(objectiveContinuation ? { objectiveContinuation: true } : {}),
      requestedAt,
      onInputPreparation: ctx.recordRanOptions?.prepareInput,
      onExecutionSnapshot: ctx.recordRanOptions?.checkpoint
    })
    return signal?.aborted && outcome.state === 'rejected' ? cancelledDispatch() : outcome
  } catch (error) {
    if (signal?.aborted && error === abortSignalReason(signal)) {
      return cancelledDispatch()
    }
    if (isAgentSessionOptionRejectedError(error)) {
      return {
        state: 'rejected',
        ...agentSessionFailureWords(
          agentSessionFailureFact('providerRejected', { detail: providerDiagnosticOf(error) }),
          { surface: 'rejection' }
        )
      }
    }
    return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
  }
}

/** A send never reaches the agent while a file rewind of its workspace outlives the fence wait:
 *  it settles as rejected, never in doubt. A null outcome when the send may go on. */
async function captureTurnBaselineBeforeDispatch(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  signal: AbortSignal | undefined,
  skipSnapshot: boolean
): Promise<{ outcome: AgentSessionDispatchOutcome | null; release?: () => void }> {
  try {
    const release = await ctx.captureTurnBaseline?.(clientMessageId, signal, skipSnapshot)
    return { outcome: null, ...(release ? { release } : {}) }
  } catch (error) {
    if (!isWorkspaceRestoreWaitTimeoutError(error)) {
      throw error
    }
    return {
      outcome: {
        state: 'rejected',
        ...agentSessionFailureWords(
          agentSessionFailureFact('hostFault', { neverReachedAgent: true }),
          {
            ...ctx.failureTextContext,
            surface: 'rejection'
          }
        )
      }
    }
  }
}

function cancelledDispatch(): AgentSessionDispatchOutcome {
  return {
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), { surface: 'rejection' })
  }
}
