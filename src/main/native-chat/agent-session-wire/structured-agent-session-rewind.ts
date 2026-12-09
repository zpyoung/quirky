import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { JournalOperationReceipt } from '../agent-session-journal/journal-row-writer'
import {
  agentSessionRewindFields,
  type AgentSessionRewindParams,
  type AgentSessionRewindRecord,
  type AgentSessionRewindResult
} from '../../../shared/agent-session-rewind'
import type { AgentSessionMutationResult } from '../../../shared/agent-session-wire'
import type { AgentSessionOperationOutcome } from '../../../shared/agent-session-operation-ledger'
import {
  agentSessionFingerprintConflict,
  computeAgentSessionPayloadFingerprint
} from '../../../shared/agent-session-mutation-envelope'
import { segmentOfItem, segmentsAfterItem } from '../harness-switch/segment-attribution'
import { restChat } from '../harness-switch/harness-switch-operation'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-host-mutations'
import {
  runWithReadyStructuredAgentSessionOperation,
  openWithReadyStructuredAgentSessionChild,
  type ReadyOperationSelection
} from './structured-agent-session-ready-operation'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import type { StructuredAgentSessionCaller } from './structured-agent-session-host-types'
import {
  admitAndRunAgentSessionMutation,
  AGENT_SESSION_NOT_ATTACHED
} from './structured-agent-session-mutation-admission'
import { hostStructuredAgentSessionCurrentWork } from './structured-agent-session-host-current-work'
import { conversationCommandBlocked } from './structured-conversation-command-admission'
import { completedStructuredRewind } from './structured-rewind-replay'
import { rewindRefusal, rewindRefusalBehindClear } from './structured-rewind-refusal'
import {
  isStructuredRewindTarget,
  providerItemIdOf,
  structuredRewindCut
} from './structured-rewind-cut'
import { persistRewindRecord, recoverStructuredRewind } from './structured-rewind-recovery'
import {
  discardDormantSegments,
  freshSegmentRewindKept,
  harnessSwitchHost,
  settleOnSegment,
  type RewindSwitchRow,
  type SegmentRestore
} from './structured-rewind-segments'
import { rewindInDoubt, sendPreparation } from './structured-agent-session-send-preparation'
import {
  pruneStructuredRewoundCheckpoints,
  restoreStructuredRewindFilesFirst,
  settleStructuredRewindProvider
} from './structured-rewind-files'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'
import { rewindPortableStructuredAgentSession } from './structured-rewind-portable'

export async function rewindStructuredAgentSession(
  context: StructuredAgentSessionMutationContext,
  attachContext: StructuredAgentSessionAttachContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionRewindParams
): Promise<AgentSessionMutationResult<AgentSessionRewindResult>> {
  const { sessionId } = params.envelope
  const original = context.deps.store.getRecord(sessionId)
  const entered = await enterRewindTargetSegment(context, attachContext, caller, params)
  if (entered.kind === 'refused') {
    return entered.refusal
  }
  // The rewind either commits its journal cut or leaves the chat on the segments it started with.
  const undoEntry = async (): Promise<void> => {
    if (entered.restore && !rewindInDoubt(context.deps.store.getRecord(sessionId))) {
      await entered.restore()
    }
  }
  let result: AgentSessionMutationResult<AgentSessionRewindResult>
  try {
    result =
      entered.kind === 'fresh'
        ? await rewindIntoFreshSegment(context, caller, params, entered.switchRow, original)
        : await rewindOnLiveSegment(context, attachContext, caller, params, original)
  } catch (error) {
    await undoEntry()
    throw error
  }
  if (!result.ok) {
    await undoEntry()
  }
  return result
}

async function rewindOnLiveSegment(
  context: StructuredAgentSessionMutationContext,
  attachContext: StructuredAgentSessionAttachContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionRewindParams,
  original: AgentSessionRecord | null
): Promise<AgentSessionMutationResult<AgentSessionRewindResult>> {
  const { sessionId, clientOperationId } = params.envelope
  const {
    readChildWork,
    childWorkOpen,
    deps: { store }
  } = context
  const operation = rewindOperation(params)
  const initial = store.getRecord(sessionId)
  const portable = initial !== null && context.deps.agents.supportsPortableRewind(initial)
  // A rewind by fork or fresh start can be committed without starting the old agent.
  const rewindsWithoutChild =
    portable ||
    (initial !== null &&
      context.deps.agents.registration(initial.provider)?.adapter.forkForRewind !== undefined)
  const run = async (selection: ReadyOperationSelection) => {
    let completionReceipt: JournalOperationReceipt | undefined
    const result = await admitAndRunAgentSessionMutation<AgentSessionRewindResult>({
      store,
      adapter: context.deps.adapter,
      agents: context.deps.agents,
      logger: context.deps.logger,
      callerKey: caller.callerKey,
      envelope: params.envelope,
      // A provider's own rewind needs it running, so an agent at rest is started first.
      prepareSession: rewindsWithoutChild
        ? sendPreparation(context, params.envelope, { refusesInRun: true }, selection)
        : openWithReadyStructuredAgentSessionChild(context, params.envelope, selection),
      journal: () => context.sessions.get(sessionId)?.journal,
      currentWork: () =>
        hostStructuredAgentSessionCurrentWork({ store, sessions: context.sessions }, sessionId),
      publish: (journal) => context.publish(sessionId, journal),
      now: context.now,
      plan: {
        ...operation,
        // A fork is written to the conversation, not the agent, so whoever owns the agent does not matter.
        ...(rewindsWithoutChild ? { conversationWrite: true } : {}),
        recoverUnknownFromDurableState: true,
        settlesWithWrite: true,
        ...rewindOutcomes(context, caller, params),
        successReceipt: () => ({
          write: (db) => completionReceipt!.write(db),
          committed: () => completionReceipt!.committed()
        }),
        run: async (ctx) => {
          await attachContext.runtimeState.flushEventSink(sessionId)
          const record = store.getRecord(sessionId)!
          const support = ctx.adapter.rewindSupport?.(sessionId, ctx.agent)
          if (!portable && !support?.supported) {
            return rewindRefusal(support?.reason ?? 'unsupported')
          }
          if (rewindInDoubt(record)) {
            return rewindRefusal('outcome-unknown')
          }
          const childWork = { views: readChildWork(sessionId), open: childWorkOpen(sessionId) }
          if (conversationCommandBlocked(ctx, record, childWork, 'handover')) {
            return rewindRefusal('busy')
          }
          if (ctx.journal.cursor().epoch !== params.expectedEpoch) {
            return rewindRefusal('stale-epoch')
          }
          if (!isStructuredRewindTarget(ctx.journal, params.itemId)) {
            return rewindRefusal('invalid-target')
          }
          if (portable) {
            return rewindPortableStructuredAgentSession({
              context,
              attachContext,
              ctx,
              record,
              original: original ?? record,
              params,
              callerKey: caller.callerKey,
              writeReceipt: (receipt) => {
                completionReceipt = receipt
                return ctx.operationReceipt!
              }
            })
          }
          // The head belongs to the record's provider: the record store refuses any other.
          const head = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
          const cut = head
            ? structuredRewindCut(ctx.journal, {
                itemId: params.itemId,
                provider: record.provider,
                nativeId: head.nativeId
              })
            : null
          if (!cut) {
            return rewindRefusal('invalid-target')
          }
          await ctx.journal.stageRewindUndo(original ?? record, clientOperationId)
          const restored = await restoreStructuredRewindFilesFirst(context, sessionId, params)
          if (!restored.ok) {
            return rewindRefusal(restored.reason)
          }
          const fork =
            'beforeMessage' in cut
              ? await ctx.adapter.forkForRewind?.({
                  record,
                  beforeMessage: cut.beforeMessage,
                  rewindOperationId: clientOperationId
                })
              : undefined
          if (fork && !fork.ok) {
            await restored.undo()
            return rewindRefusal(fork.reason)
          }
          const contextFloor = ctx.journal.context.floor()
          const prepared: AgentSessionRewindRecord = {
            operationId: clientOperationId,
            callerKey: caller.callerKey,
            itemId: params.itemId,
            providerItemId: providerItemIdOf(ctx.journal, params.itemId),
            expectedEpoch: params.expectedEpoch,
            ...(params.restoreFiles ? { restoreFiles: true } : {}),
            ...restored.files,
            phase: 'prepared',
            ...(fork?.ok ? { providerFork: fork.fork } : {}),
            ...(contextFloor && record.providerContextBoundary
              ? {
                  contextClearOperationId: record.providerContextBoundary.operationId,
                  contextClearSequence: contextFloor.sequence
                }
              : {})
          }
          await persistRewindRecord(store, sessionId, ctx.fence, prepared)
          ctx.publish()
          const provider =
            'beforeTurnId' in cut
              ? await ctx.adapter.rewind!({
                  sessionId,
                  fence: ctx.fence,
                  beforeTurnId: cut.beforeTurnId
                })
              : await stopForFork(context, sessionId)
          const fence = store.getRecord(sessionId)!.lease.runtimeFence
          const providerRefusal = await settleStructuredRewindProvider(
            context,
            sessionId,
            fence,
            prepared,
            provider
          )
          if (providerRefusal) {
            return rewindRefusal(providerRefusal)
          }
          const journal = context.sessions.get(sessionId)!.journal
          await attachContext.runtimeState.flushEventSink(sessionId)
          await recoverStructuredRewind(
            context.deps,
            sessionId,
            journal,
            fence,
            undefined,
            (rewind, currentFence, cursor) => {
              completionReceipt = store.conversationReceipts.rewind(
                sessionId,
                currentFence,
                rewind,
                cursor
              )
              return ctx.operationReceipt!
            }
          )
          context.publish(sessionId, journal)
          return {
            ok: true,
            value: {
              itemId: params.itemId,
              epoch: journal.cursor().epoch,
              ...(contextFloor ? { sequence: journal.cursor().sequence } : {}),
              ...restored.files
            }
          }
        }
      }
    })
    return withCurrentPosition(context, sessionId, result)
  }
  return runWithReadyStructuredAgentSessionOperation(
    context,
    caller.callerKey,
    params.envelope,
    operation,
    run,
    {
      needsAgent: () => !rewindsWithoutChild,
      beforeAgent: () => rewindRefusalBehindClear(context.sessions.get(sessionId)?.journal, params)
    }
  )
}

/** The rewound conversation must not keep running: the next launch continues in the fork. */
async function stopForFork(
  context: StructuredAgentSessionMutationContext,
  sessionId: string
): Promise<{ ok: true }> {
  await context.stopAgent(sessionId, { cause: 'evict', resting: true })
  return { ok: true }
}

const rewindOperation = (params: AgentSessionRewindParams) => ({
  method: 'agentSession.rewind',
  fields: agentSessionRewindFields(params)
})

/** What a rewind records for its operation id and answers a replay with. */
function rewindOutcomes(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionRewindParams
) {
  const { sessionId, clientOperationId } = params.envelope
  return {
    settledOutcome: (rewind: AgentSessionRewindResult): AgentSessionOperationOutcome => ({
      status: 'succeeded',
      sessionId,
      rewind
    }),
    replay: (
      _ctx: AgentSessionTurnContext,
      outcome: AgentSessionOperationOutcome
    ): AgentSessionRewindResult | null =>
      outcome.status === 'succeeded' && outcome.rewind
        ? outcome.rewind
        : completedStructuredRewind(
            context.deps.store.getRecord(sessionId)?.rewind,
            caller.callerKey,
            clientOperationId
          )
  }
}

function withCurrentPosition(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  result: AgentSessionMutationResult<AgentSessionRewindResult>
): AgentSessionMutationResult<AgentSessionRewindResult> {
  return result.ok
    ? {
        ...result,
        fence: context.deps.store.getRecord(sessionId)!.lease.runtimeFence,
        cursor: context.sessions.get(sessionId)!.journal.cursor()
      }
    : result
}

type EnteredSegment =
  | { kind: 'same'; restore?: SegmentRestore }
  | { kind: 'refused'; refusal: ReturnType<typeof rewindRefusal> }
  | { kind: 'fresh'; switchRow: RewindSwitchRow; restore: SegmentRestore }

/**
 * Puts the chat on the segment that made the rewind target, dropping every segment that started
 * after the target, dormant ones of the target's own harness included, so no discarded provider
 * session stays resumable. `same`: the target is on the live segment (a later stretch of another
 * harness was dropped, if any), or the call is not a first run, so the ordinary rewind takes it
 * from here. `fresh`: the target's harness cannot rewind natively, so a new segment of it was
 * founded and the journal still has to be cut (`rewindIntoFreshSegment`). Either answer carries
 * `restore`, which the caller runs when the rewind does not commit. Files are never touched.
 */
async function enterRewindTargetSegment(
  context: StructuredAgentSessionMutationContext,
  attachContext: StructuredAgentSessionAttachContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionRewindParams
): Promise<EnteredSegment> {
  const { sessionId } = params.envelope
  const { store, agents } = context.deps
  if (!store.getRecord(sessionId)?.dormantSegments?.length) {
    return { kind: 'same' }
  }
  const operation = rewindOperation(params)
  const hostFingerprint = computeAgentSessionPayloadFingerprint({
    method: operation.method,
    sessionId,
    fields: operation.fields
  })
  const refused = (reason: Parameters<typeof rewindRefusal>[0]): EnteredSegment => ({
    kind: 'refused',
    refusal: rewindRefusal(reason)
  })
  return context.serialize<EnteredSegment>(sessionId, async () => {
    const record = store.getRecord(sessionId)
    const ledger = store.evaluateMutationOperation({
      callerKey: caller.callerKey,
      envelope: params.envelope,
      hostFingerprint,
      now: context.now()
    })
    if (
      !record ||
      ledger?.decision.decision !== 'admit' ||
      agentSessionFingerprintConflict(params.envelope, hostFingerprint)
    ) {
      return { kind: 'same' }
    }
    const session = await context.openConversation(sessionId)
    const items = session?.journal.snapshot().items ?? []
    const target = segmentOfItem(items, record, params.itemId)
    if (!session || !target) {
      return { kind: 'same' }
    }
    const stale = new Set(
      [...segmentsAfterItem(items, params.itemId)].filter((id) => id !== target.segmentId)
    )
    const droppedLater = new Set(
      (record.dormantSegments ?? []).map((s) => s.segmentId).filter((id) => stale.has(id))
    )
    if (target.live && droppedLater.size === 0) {
      return { kind: 'same' }
    }
    const { journal } = session
    const segment = target.live ? null : target.dormant
    if (rewindInDoubt(record)) {
      return refused('outcome-unknown')
    }
    if (journal.cursor().epoch !== params.expectedEpoch) {
      return refused('stale-epoch')
    }
    if ((!target.live && !segment) || !isStructuredRewindTarget(journal, params.itemId)) {
      return refused('invalid-target')
    }
    const behindClear = rewindRefusalBehindClear(journal, params)
    if (behindClear) {
      return { kind: 'refused', refusal: behindClear }
    }
    const blocked = conversationCommandBlocked(
      {
        sessionId,
        fence: record.lease.runtimeFence,
        journal,
        currentWork: () =>
          hostStructuredAgentSessionCurrentWork({ store, sessions: context.sessions }, sessionId),
        adapter: context.deps.adapter
      },
      record,
      { views: context.readChildWork(sessionId), open: context.childWorkOpen(sessionId) },
      'handover'
    )
    if (blocked) {
      return refused('busy')
    }
    const host = harnessSwitchHost(context, attachContext)
    if (await host.reconcileLeases(sessionId)) {
      return refused('outcome-unknown')
    }
    if (await restChat(host, session, sessionId, false)) {
      return refused('busy')
    }
    if (!segment) {
      return { kind: 'same', restore: await discardDormantSegments(host, sessionId, droppedLater) }
    }
    const native =
      agents.capabilities(segment.provider)?.rewind === true &&
      segment.providerHandleChain.length > 0
    const settled = await settleOnSegment(host, session, sessionId, {
      segment,
      stale,
      itemId: params.itemId,
      native
    })
    return settled.switchRow
      ? { kind: 'fresh', switchRow: settled.switchRow, restore: settled.restore }
      : { kind: 'same', restore: settled.restore }
  })
}

/** The rewind of a chat whose target harness has no native rewind: the journal is cut to before
 *  the target, with the switch row that founded the fresh segment kept, in one transaction with
 *  the operation's answer. */
async function rewindIntoFreshSegment(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionRewindParams,
  switchRow: RewindSwitchRow,
  original: AgentSessionRecord | null
): Promise<AgentSessionMutationResult<AgentSessionRewindResult>> {
  const { sessionId, clientOperationId } = params.envelope
  const { store } = context.deps
  let completionReceipt: JournalOperationReceipt | undefined
  const operation = rewindOperation(params)
  const result = await context.serialize(sessionId, () =>
    admitAndRunAgentSessionMutation<AgentSessionRewindResult>({
      store,
      adapter: context.deps.adapter,
      agents: context.deps.agents,
      logger: context.deps.logger,
      callerKey: caller.callerKey,
      envelope: params.envelope,
      prepareSession: async () =>
        (await context.openConversation(sessionId))
          ? { ok: true }
          : { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED },
      journal: () => context.sessions.get(sessionId)?.journal,
      currentWork: () =>
        hostStructuredAgentSessionCurrentWork({ store, sessions: context.sessions }, sessionId),
      publish: (journal) => context.publish(sessionId, journal),
      now: context.now,
      plan: {
        ...operation,
        conversationWrite: true,
        recoverUnknownFromDurableState: true,
        settlesWithWrite: true,
        ...rewindOutcomes(context, caller, params),
        successReceipt: () => ({
          write: (db) => completionReceipt!.write(db),
          committed: () => completionReceipt!.committed()
        }),
        run: async (ctx) => {
          if (rewindInDoubt(store.getRecord(sessionId))) {
            return rewindRefusal('outcome-unknown')
          }
          if (ctx.journal.cursor().epoch !== params.expectedEpoch) {
            return rewindRefusal('stale-epoch')
          }
          const kept = isStructuredRewindTarget(ctx.journal, params.itemId)
            ? freshSegmentRewindKept(ctx.journal, params.itemId, switchRow)
            : null
          if (!kept) {
            return rewindRefusal('invalid-target')
          }
          await ctx.journal.stageRewindUndo(
            original ?? store.getRecord(sessionId)!,
            clientOperationId
          )
          const restored = await restoreStructuredRewindFilesFirst(context, sessionId, params)
          if (!restored.ok) {
            return rewindRefusal(restored.reason)
          }
          const { files } = restored
          const cursor = await ctx.journal
            .replaceEpochItems('handle_forked', ctx.fence, kept, (replaced) => {
              completionReceipt = store.operationOutcomeReceipt({
                callerKey: caller.callerKey,
                operationId: clientOperationId,
                outcome: {
                  status: 'succeeded',
                  sessionId,
                  rewind: { itemId: params.itemId, epoch: replaced.epoch, ...files }
                }
              })
              return ctx.journal.confirmRewindUndo(
                clientOperationId,
                replaced,
                ctx.operationReceipt!
              )
            })
            .catch(async (error: unknown) => {
              await restored.undo()
              throw error
            })
          context.publish(sessionId, ctx.journal)
          await pruneStructuredRewoundCheckpoints(context, sessionId, params.itemId)
          return { ok: true, value: { itemId: params.itemId, epoch: cursor.epoch, ...files } }
        }
      }
    })
  )
  return withCurrentPosition(context, sessionId, result)
}
