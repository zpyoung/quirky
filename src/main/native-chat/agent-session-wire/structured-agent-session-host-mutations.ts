// Everything a client can ask a session to do: send a turn, cancel one, answer a prompt, change an
// option, read the options back.
//
// They share one shape — admit the envelope against the lease, run a plan, publish the journal — so
// they share one path here rather than five copies in the host. The host keeps attach and teardown.
// Each opens the conversation first. A send, a Stop and an option pick are conversation writes,
// admitted without the writer lease; the delivery loop starts the provider child a send needs, and
// an operation only the provider can perform starts it before admission.

import { randomUUID } from 'node:crypto'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session-mutation-envelope'
import { latestNativeChatUsageLimitCut } from '../../../shared/native-chat-usage-limit-cut'
import { refuse } from '../../../shared/agent-session-wire'
import { createStructuredAgentSessionOperationId } from '../../../shared/structured-agent-session-mutation'
import type {
  AgentSessionRewindParams,
  AgentSessionRewindUndoParams
} from '../../../shared/agent-session-rewind'
import {
  rewindWithConsults,
  type ConsultSessionLifecycle
} from '../consult/consult-session-lifecycle-hooks'
import { rewindStructuredAgentSession } from './structured-agent-session-rewind'
import { undoStructuredAgentSessionRewind } from './structured-rewind-undo'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/structured-agent-session-send-mutation'
import { contextStructuredAgentSessionCurrentWork } from './structured-agent-session-current-work'
import { shouldQueueStructuredAgentSessionSend } from './structured-agent-session-queued-messages'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionOptionResult,
  AgentSessionPromptResult,
  AgentSessionSendResult
} from '../../../shared/agent-session-wire'
import type { AgentSessionPromptRequest } from './structured-agent-session-turns-prompt'
import {
  mutateStructuredAgentSession,
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import {
  openForProviderWrite,
  openForWrite,
  sendPreparation,
  structuredAgentSessionSendBlock
} from './structured-agent-session-send-preparation'
import {
  cancelPlan,
  promptPlan,
  sendPlan,
  setOptionPlan,
  type MutationPlan
} from './structured-agent-session-mutation-plans'
import { agentSessionMutationAdmitsNow } from './structured-agent-session-mutation-admits-now'
import { runQueueableStructuredAgentSessionSend } from './structured-agent-session-queued-send'
import type { StructuredAgentSessionSendControl } from '../../../shared/structured-agent-session-send-mutation'
import { queueBatchBodyEligible } from '../../../shared/agent-session-queue-batch'
import { cancelStructuredAgentSessionPrompt } from './structured-agent-session-prompt-cancel'
import { mutateWithChatStop } from './structured-agent-session-chat-stop'
import { runAfterRewindStart } from './structured-agent-session-ready-operation'
export type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from './structured-agent-session-host-types'
import {
  readStructuredAgentSessionOptions,
  IN_PROCESS_OPTIONS_READER,
  recordStructuredAgentSessionOptionIntent,
  type StructuredAgentSessionOptionsReader
} from './structured-agent-session-options-read'
import { settleStructuredAgentSessionLateDispatch } from './structured-agent-session-late-dispatch'
import { manualChatUsageLimitRefusal } from './structured-chat-usage-limit'

export function sendStructuredAgentSessionTurn(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: {
    envelope: AgentSessionMutationEnvelope
    body: AgentJournalMessageItem
    retryUnknown?: true
    delivery?: 'queue-if-active'
    queuedAgent?: StructuredAgentSessionSendControl['queuedAgent']
    /** Host-local: whether the sending client can manage an image card. */
    queuedImageCards?: boolean
    options?: Readonly<Record<string, string>>
    usageLimitContinuationOfTurnItemId?: string
    /** Host-local, never on the wire: clientMessageId of the request this host send
     *  continues, asserted by the sending controller and verified at handover. */
    continuationOf?: string
    /** Host-local, set only by the client-facing `agentSession.send` RPC (the
     *  renderer's launch prompt included): recorded as the submission's `client`
     *  origin, so a restart or a close keeps it as a card if it never reached the
     *  agent. Orchestration mail, a restart continuation and `agent.launch`'s host-sent
     *  prompt never set it. */
    userSend?: true
    /** Host-local, never on the wire: a person's message the host sends for them, such as a
     *  launch's first prompt. `userSend` is always one; another agent's message carries `from`. */
    personsMessage?: true
    beforeRun?: () => void
    /** Host-local: a person's message a running debate takes as an interjection, so it starts no
     *  turn of its own. */
    debateInterjection?: () => boolean
  },
  arrival?: Parameters<typeof sendPreparation>[2]
): Promise<AgentSessionMutationResult<AgentSessionSendResult>> {
  // read once per run, so the plan and the queue agree on it
  let interjecting = false
  const plan = sendPlan({ ...params, recordedInPlace: () => interjecting })
  return runAfterRewindStart(context, caller.callerKey, params.envelope, plan, (selection) =>
    runStructuredAgentSessionMutation(
      context,
      caller,
      params.envelope,
      {
        ...plan,
        run: async (ctx) => {
          const record = context.deps.store.getRecord(ctx.sessionId)
          const blocked = structuredAgentSessionSendBlock(record)
          if (blocked) {
            return blocked
          }
          if (
            params.queuedAgent &&
            (params.retryUnknown ||
              params.usageLimitContinuationOfTurnItemId ||
              !queueBatchBodyEligible(params.body) ||
              !context.deps.queuedHarnessSwitch ||
              !context.deps.agents.definition(params.queuedAgent))
          ) {
            return {
              ok: false,
              refusal: {
                code: 'agent_session_operation_invalid',
                message: 'This agent cannot be picked for this message.'
              }
            }
          }
          if (params.usageLimitContinuationOfTurnItemId !== undefined) {
            const snapshot = ctx.journal.snapshot()
            const cut = latestNativeChatUsageLimitCut(snapshot.items, snapshot.submissions)
            if (
              cut?.turnItemId !== params.usageLimitContinuationOfTurnItemId ||
              shouldQueueStructuredAgentSessionSend({
                record,
                journal: ctx.journal,
                work: contextStructuredAgentSessionCurrentWork(ctx)
              })
            ) {
              return {
                ok: false as const,
                refusal: refuse(
                  'agent_session_operation_invalid',
                  { reason: 'continuationSuperseded' },
                  'This chat has moved on. Check the latest messages before continuing.'
                )
              }
            }
            const waiting = await manualChatUsageLimitRefusal({
              record,
              accounts: context.deps.chatAccounts,
              cutFence: ctx.journal.itemFence(cut.turnItemId),
              resetsAt: cut.usageLimit.resetsAt,
              now: context.now()
            })
            if (waiting) {
              return { ok: false as const, refusal: waiting }
            }
          }
          interjecting =
            params.queuedAgent === undefined &&
            params.userSend === true &&
            params.body.from === undefined &&
            params.debateInterjection?.() === true
          if (interjecting) {
            return plan.run(ctx)
          }
          return runQueueableStructuredAgentSessionSend(context, ctx, params, () => plan.run(ctx))
        }
      },
      sendPreparation(context, params.envelope, arrival, selection)
    )
  )
}

export function cancelStructuredAgentSessionTurn(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: {
    envelope: AgentSessionMutationEnvelope
    turnId?: string
    scope?: 'background-tasks'
    taskId?: string
    prompt?: { itemId: string; expectedRevision: number }
    /** Host-local: a coordinator stops only a still-current turn with no pending provider prompt. */
    admitInterrupt?: () => boolean
  }
): Promise<AgentSessionMutationResult<AgentSessionCancelResult>> {
  if (params.scope) {
    const { sessionId } = params.envelope
    return mutateStructuredAgentSession(
      context,
      caller,
      params.envelope,
      cancelPlan({
        ...params,
        childWork: () => context.readChildWork(sessionId),
        acknowledgeStops: (evidence) => context.publishChildWork(sessionId, evidence),
        captureStops: (targets) =>
          context.captureChildWorkStops(
            sessionId,
            targets.map((target) => target.providerId)
          ),
        // Untargeted, with work no record lists: the idle sweep's stop ends it with the agent.
        ...(params.taskId === undefined
          ? {
              unlisted: {
                present: () => context.childWorkIncomplete(sessionId),
                stop: () => context.stopAgent(sessionId, { cause: 'evict', resting: true })
              }
            }
          : {})
      }),
      openForProviderWrite(context, params.envelope)
    )
  }
  const plan = cancelPlan(params)
  const { prompt } = params
  const stoppedPrePrompt =
    !prompt && params.turnId === undefined
      ? abortProviderWaitForStop(context, caller, params.envelope, plan)
      : false
  // A card's Cancel stops whatever the chat has in flight, as the Stop button does; it reaches the
  // Stop only for a card the live turn raised (`cancelStructuredAgentSessionPrompt`).
  const stopped = prompt ? { envelope: params.envelope } : { ...params, stoppedPrePrompt }
  return mutateWithChatStop(context, caller, stopped, plan, (ctx, stop) =>
    prompt
      ? cancelStructuredAgentSessionPrompt(
          ctx,
          { ...(params.turnId !== undefined ? { turnId: params.turnId } : {}), prompt },
          { stop, interrupt: () => plan.run(ctx) }
        )
      : stop().then(({ outcome }) => outcome)
  )
}

/** A Stop must not wait behind a start the provider may never answer: the start the session's
 *  queue is waiting on stops now, as a close's does, and the Stop's own step then finds no child.
 *  Only a Stop admission would run now; one naming a turn is about a child already gone, so it
 *  leaves a newer start alone. */
function abortProviderWaitForStop(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  envelope: AgentSessionMutationEnvelope,
  plan: MutationPlan<AgentSessionCancelResult>
): boolean {
  const { store } = context.deps
  if (
    !agentSessionMutationAdmitsNow({
      store,
      callerKey: caller.callerKey,
      envelope,
      plan,
      now: context.now
    })
  ) {
    return false
  }
  return context.acquireAborts.abort(envelope.sessionId, 'stopped while starting')
}

export function respondToStructuredAgentSessionPrompt(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionPromptRequest & { envelope: AgentSessionMutationEnvelope }
): Promise<AgentSessionMutationResult<AgentSessionPromptResult>> {
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    promptPlan(params),
    openForProviderWrite(context, params.envelope)
  )
}

export async function setStructuredAgentSessionOption(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; key: string; value: string }
): Promise<AgentSessionMutationResult<AgentSessionOptionResult>> {
  const plan = setOptionPlan(params)
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    {
      ...plan,
      conversationWrite: true,
      run: (ctx) => recordStructuredAgentSessionOptionIntent(context.deps, ctx, params)
    },
    openForWrite(context, params.envelope)
  )
}

/** The host's thin mutation surface. Each call re-reads the context, so a session
 *  map or fence that moves between calls is never captured by a stale closure. */
export function structuredAgentSessionMutationDelegates(
  context: () => StructuredAgentSessionMutationContext,
  attachContext: () => StructuredAgentSessionAttachContext,
  host: { consultLifecycle: ConsultSessionLifecycle | null }
) {
  return {
    cancel: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof cancelStructuredAgentSessionTurn>[2]
    ) => cancelStructuredAgentSessionTurn(context(), caller, params),
    respondToPrompt: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof respondToStructuredAgentSessionPrompt>[2]
    ) => respondToStructuredAgentSessionPrompt(context(), caller, params),
    setOption: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof setStructuredAgentSessionOption>[2]
    ) => setStructuredAgentSessionOption(context(), caller, params),
    // The RPC handler always names its client's reader; only in-process callers omit it.
    readOptions: (
      sessionId: string,
      reader: StructuredAgentSessionOptionsReader = IN_PROCESS_OPTIONS_READER
    ) => readStructuredAgentSessionOptions(context(), sessionId, reader),
    rewind: (caller: StructuredAgentSessionCaller, params: AgentSessionRewindParams) =>
      rewindWithConsults(host.consultLifecycle, params, () =>
        rewindStructuredAgentSession(context(), attachContext(), caller, params)
      ),
    undoRewind: (params: AgentSessionRewindUndoParams) =>
      undoStructuredAgentSessionRewind(context(), attachContext(), params),
    settleLateDispatch: (input: Parameters<typeof settleStructuredAgentSessionLateDispatch>[1]) =>
      settleStructuredAgentSessionLateDispatch(context(), input)
  }
}

const HOST_WORKSTREAM_PIPELINES_CALLER: StructuredAgentSessionCaller = {
  callerKey: 'host:workstream-pipelines'
}

export type HostInitiatedSessionMutations = {
  cancelTurn(
    sessionId: string,
    turnId?: string
  ): Promise<AgentSessionMutationResult<AgentSessionCancelResult>>
  sendTurn(
    sessionId: string,
    text: string,
    /** A stable operation id replays instead of resending; the caller names whose send it is. */
    options?: { clientOperationId?: string; callerKey?: string; continuationOf?: string }
  ): Promise<AgentSessionMutationResult<AgentSessionSendResult>>
}

/** Mutations initiated by host subsystems (such as workstream pipelines) on behalf of Quirky itself. */
export function hostInitiatedSessionMutations(
  context: StructuredAgentSessionMutationContext | (() => StructuredAgentSessionMutationContext)
): HostInitiatedSessionMutations {
  const resolveContext = (): StructuredAgentSessionMutationContext =>
    typeof context === 'function' ? context() : context

  return {
    cancelTurn: (sessionId, turnId) => {
      const ctx = resolveContext()
      const fields = turnId !== undefined ? { turnId } : {}
      const envelope: AgentSessionMutationEnvelope = {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID, ctx.now()),
        expectedRuntimeFence: ctx.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId,
          fields
        })
      }
      return cancelStructuredAgentSessionTurn(ctx, HOST_WORKSTREAM_PIPELINES_CALLER, {
        envelope,
        ...(turnId !== undefined ? { turnId } : {})
      })
    },
    sendTurn: (sessionId, text, options) => {
      const ctx = resolveContext()
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text }]
      }
      const mutation = structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId:
          options?.clientOperationId ??
          createStructuredAgentSessionOperationId(randomUUID, ctx.now()),
        expectedRuntimeFence: ctx.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
        body
      })
      const caller = options?.callerKey
        ? { callerKey: options.callerKey }
        : HOST_WORKSTREAM_PIPELINES_CALLER
      return sendStructuredAgentSessionTurn(ctx, caller, {
        ...mutation,
        ...(options?.continuationOf !== undefined ? { continuationOf: options.continuationOf } : {})
      })
    }
  }
}
