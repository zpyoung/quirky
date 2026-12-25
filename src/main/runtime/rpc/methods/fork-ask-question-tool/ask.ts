import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import {
  hasRuntimePairedProvenance,
  hasUserTransportProvenance
} from '../../user-transport-provenance'
import { isTerminalAskStatus } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import {
  ASK_DEFAULT_CHUNK_MS,
  ASK_MAX_CHUNK_MS,
  validateAskSpec,
  type AskRegistryEvent,
  type AskSpec
} from '../../../../../shared/fork-ask-question-tool/ask-question-schema'
import type { AskDb } from '../../../../fork-ask-question-tool/ask-db'
import { isApprovalRequestId } from '../../../approvals/approval-gate'
import { askHoldKey } from '../../../../avatar/avatar-offer-inputs'
import { getNeedsYouLedger } from '../../../../needs-you/needs-you-ledger'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'
import { recordAvatarUserAnswer } from '../avatar'
import {
  AVATAR_FLOOR_REQUEST_ID_PREFIX,
  AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX
} from '../../../../../shared/avatar/avatar-types'
import {
  AVATAR_REVIEWED_CHANGE_CAPABILITY,
  AVATAR_VERIFIED_HOLD_CAPABILITY
} from '../../../../../shared/avatar/avatar-capability'
import { BOT_ASK_REQUEST_ID_PREFIX } from '../../../../bots/bot-asks'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../../../shared/avatar/avatar-agent-contract'
import { PublicRpcError } from '../../public-rpc-error'
import { validateAskAnswerSubmission } from '../../../../../shared/fork-ask-question-tool/ask-answer-validation'
import { registryEventFromRow } from './ask-envelope-from-row'
import {
  cancelHandoff,
  commitHandoffAnswer,
  onHandoffAskChanged,
  resolveForcedHandoff,
  resolveHandoffDispatch,
  resolveRestoredWorkerHandoff,
  updatePartialHandoff,
  waitHandoffChunk
} from './ask-handoff-lifecycle'
import {
  resolveAskAttribution,
  type AskAttribution,
  type ProvenAskOrigin
} from './ask-pane-attribution'
import {
  AskAnswerParams,
  AskCancelParams,
  AskRegisterParams,
  AskSnapshotParams,
  AskSubscribeParams,
  AskUpdatePartialParams,
  AskWaitParams
} from '../../../../../shared/rpc-contract/ask-params'

function buildNoUiUnavailableReason(attribution: AskAttribution, fromChat: boolean): string {
  if (fromChat) {
    return "no Quirky desktop window or phone is open to show this chat's question"
  }
  return attribution.anyIdentityClaimed
    ? 'no attached UI and no active orchestration run to hand off to'
    : 'no attached UI: set QUIRKY_PANE_KEY, QUIRKY_TERMINAL_HANDLE, QUIRKY_WORKTREE_ID, or QUIRKY_WORKSPACE_ID'
}

/**
 * Where the host itself places an agent's ask. A CLI's pane and handle params, and a chat's session
 * id, are only what its environment says, so they count only once a secret the host gave proves
 * them: the terminal's launch token, or the session's proof. The desktop, phones and Quirky's own
 * callers are unchanged.
 */
function provenAskOrigin(
  ctx: Pick<
    RpcContext,
    | 'runtime'
    | 'caller'
    | 'clientKind'
    | 'orchestrationCaller'
    | 'orchestrationCompatibilityEvidence'
  >
): ProvenAskOrigin | undefined {
  const mustProve =
    ctx.caller?.kind === 'local-cli' ||
    hasRuntimePairedProvenance(ctx.caller, ctx.clientKind) ||
    (ctx.caller === undefined && ctx.clientKind !== undefined)
  if (!mustProve) {
    return undefined
  }
  if (ctx.orchestrationCaller) {
    return ctx.orchestrationCaller.holdsSessionProof
      ? {
          paneKey: ctx.orchestrationCaller.paneKey,
          terminalHandle: ctx.orchestrationCaller.terminalHandle,
          // the chat branch places it by workspace; a worktree here would hand it to a worker's run
          worktreeId: null
        }
      : null
  }
  const terminal = ctx.runtime.verifyOrchestrationCompatibilityCaller(
    ctx.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchOnly: true }
  )
  if (!terminal) {
    return null
  }
  return {
    paneKey: terminal.paneKey,
    terminalHandle: terminal.terminalHandle,
    worktreeId: ctx.runtime.getTerminalWorktreeIdForPaneKey(terminal.paneKey)
  }
}

function avatarFloorRequiresUser(verb: 'answered' | 'cancelled'): PublicRpcError {
  return new PublicRpcError(
    'unauthorized',
    'avatar_floor_requires_user',
    [
      {
        command: 'wait for the user to answer in Quirky',
        why: `the avatar's floor holds cannot be ${verb} by an agent or CLI`
      }
    ],
    undefined,
    'This is something the avatar held for the user; only the user can answer it in Quirky.'
  )
}

/** Only a client that renders what a verified hold shows may answer it; in-process is this build. */
function clientCanVerifyHold(ctx: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AVATAR_VERIFIED_HOLD_CAPABILITY) === true
  )
}

function clientCannotVerify(): PublicRpcError {
  return new PublicRpcError(
    'unauthorized',
    'client_cannot_verify',
    [],
    undefined,
    `This client can't show what you'd be approving. ${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}`
  )
}

function formatSpecErrors(errors: { path: string; message: string }[]): string {
  return errors
    .map((error) => (error.path ? `${error.path}: ${error.message}` : error.message))
    .join('; ')
}

// Why: the watermark is the store's true head seq, not a max over pending (or paneKey-filtered)
// rows — a resolved ask can hold a higher seq than any pending one, so that max would under-report
// the head. A watermark too low only replays events the client already has (harmless); one too
// high silently skips events forever, so the true head is the only safe choice.
function buildPendingSnapshot(
  db: AskDb,
  epoch: string,
  paneKeyFilter?: string
): { asks: AskRegistryEvent[]; maxSeq: number } {
  const rows = db.listPending()
  const filtered =
    paneKeyFilter === undefined ? rows : rows.filter((row) => row.pane_key === paneKeyFilter)
  return { asks: filtered.map((row) => registryEventFromRow(row, epoch)), maxSeq: db.currentSeq() }
}

let askSubscriptionSeq = 0

export const ASK_METHODS = [
  defineMethod({
    name: 'ask.register',
    permission: 'workspace',
    params: AskRegisterParams,
    // C3/C4 own attribution and capability gating: register never blocks, and an ask is never
    // durably inserted for a surface no attached client can render.
    handler: async (params, ctx) => {
      const { runtime, orchestrationCaller } = ctx
      if (
        isApprovalRequestId(params.requestId) ||
        params.requestId.startsWith(AVATAR_FLOOR_REQUEST_ID_PREFIX) ||
        params.requestId.startsWith(BOT_ASK_REQUEST_ID_PREFIX)
      ) {
        throw new PublicRpcError(
          'invalid_argument',
          'reserved_request_id',
          [
            {
              command: 'use a different requestId',
              why: 'approval-, avatar-floor- and bot-ask: are reserved'
            }
          ],
          undefined,
          "Request IDs starting with approval-, avatar-floor- or bot-ask: are reserved for Quirky's own approval gates and bots."
        )
      }
      const validation = validateAskSpec(params.spec)
      if (!validation.ok) {
        throw new Error(formatSpecErrors(validation.errors))
      }
      const proven = provenAskOrigin(ctx)
      const attribution = await resolveAskAttribution(params, runtime, proven)
      const { registry, roster } = runtime.getAskServices()
      const provenChat = proven === null ? undefined : orchestrationCaller
      const sourceSessionId = provenChat?.sessionId ?? undefined

      const forced = resolveForcedHandoff(runtime, {
        handle: attribution.dispatchLookupHandle,
        paneKey: attribution.paneKey
      })
      if (forced) {
        return registry.register(
          validation.spec,
          { paneKey: null, worktreeId: attribution.worktreeId, handoff: forced },
          { requestId: params.requestId, timeoutMs: params.timeoutMs }
        )
      }

      if (attribution.paneKey && roster.hasCapableOwner(attribution.paneKey)) {
        return registry.register(
          validation.spec,
          { paneKey: attribution.paneKey, worktreeId: attribution.worktreeId, sourceSessionId },
          { requestId: params.requestId, timeoutMs: params.timeoutMs }
        )
      }

      const handoff =
        resolveHandoffDispatch(attribution, runtime) ??
        (proven === null && !orchestrationCaller
          ? resolveRestoredWorkerHandoff(
              runtime,
              ctx.orchestrationCompatibilityEvidence,
              roster.hasLocalRendererWindow()
            )
          : null)
      if (handoff) {
        return registry.register(
          validation.spec,
          { paneKey: null, worktreeId: attribution.worktreeId, handoff },
          { requestId: params.requestId, timeoutMs: params.timeoutMs }
        )
      }

      // a native chat has no pane to dock to, so its ask joins the global stack like the brain's
      if (orchestrationCaller && roster.hasGlobalAskSurface()) {
        return registry.register(
          validation.spec,
          { paneKey: null, worktreeId: provenChat?.workspaceId ?? null, sourceSessionId },
          { requestId: params.requestId, timeoutMs: params.timeoutMs }
        )
      }

      // still shown to the owner, but with no project, so no project's rules count for it
      if (attribution.claimUnproven && roster.hasGlobalAskSurface()) {
        return registry.register(
          validation.spec,
          { paneKey: null, worktreeId: null },
          { requestId: params.requestId, timeoutMs: params.timeoutMs }
        )
      }

      return {
        status: 'unavailable' as const,
        reason: buildNoUiUnavailableReason(attribution, orchestrationCaller !== undefined)
      }
    }
  }),

  defineMethod({
    name: 'ask.wait',
    permission: 'workspace',
    params: AskWaitParams,
    handler: async (params, { runtime, signal }) => {
      const { db, registry, waitGate } = runtime.getAskServices()
      const chunkMs = Math.min(params.chunkMs ?? ASK_DEFAULT_CHUNK_MS, ASK_MAX_CHUNK_MS)
      const waitSignal = signal ?? new AbortController().signal
      const row = db.getAsk(params.askId)
      // terminal and unknown asks resolve instantly, so they must not queue behind parked waits
      if (!row || isTerminalAskStatus(row.status)) {
        return registry.waitChunk(params.askId, 0, waitSignal)
      }
      return waitGate.run(() =>
        row?.origin === 'handoff'
          ? waitHandoffChunk(runtime, db, params.askId, chunkMs, waitSignal)
          : registry.waitChunk(params.askId, chunkMs, waitSignal)
      )
    }
  }),

  defineMethod({
    name: 'ask.answer',
    permission: 'workspace',
    params: AskAnswerParams,
    handler: async (params, { runtime, caller, clientKind, clientCapabilities }) => {
      const { db, registry } = runtime.getAskServices()
      const row = db.getAsk(params.askId)
      if (!row || isTerminalAskStatus(row.status)) {
        return { committed: false }
      }
      if (!hasUserTransportProvenance(caller, clientKind)) {
        if (isApprovalRequestId(row.request_id)) {
          throw new PublicRpcError(
            'unauthorized',
            'approval_requires_user',
            [
              {
                command: 'wait for the user to answer in Quirky',
                why: 'approval prompts cannot be answered by an agent or CLI'
              }
            ],
            undefined,
            'This is an approval prompt; only the user can answer it in the Quirky app.'
          )
        }
        if (row.request_id.startsWith(AVATAR_FLOOR_REQUEST_ID_PREFIX)) {
          throw avatarFloorRequiresUser('answered')
        }
      }
      if (
        row.request_id.startsWith(AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX) &&
        !clientCanVerifyHold({ clientKind, clientCapabilities })
      ) {
        throw clientCannotVerify()
      }
      const spec = JSON.parse(row.spec_json) as AskSpec
      if (
        spec.review !== undefined &&
        clientKind !== undefined &&
        !clientCapabilities?.includes(AVATAR_REVIEWED_CHANGE_CAPABILITY)
      ) {
        throw clientCannotVerify()
      }
      const validation = validateAskAnswerSubmission(spec, params.answers, params.skipped)
      if (!validation.ok) {
        throw new Error(
          validation.errors.map((error) => `${error.path}: ${error.message}`).join('; ')
        )
      }
      if (row.origin === 'handoff') {
        return commitHandoffAnswer(
          runtime,
          db,
          params.askId,
          validation.answers,
          validation.skipped
        )
      }
      const item = hasUserTransportProvenance(caller, clientKind)
        ? getNeedsYouLedger()?.openItemForHoldKey(askHoldKey(LOCAL_EXECUTION_HOST_ID, params.askId))
        : null
      const result = registry.answer(params.askId, validation.answers, validation.skipped)
      // outer answer handlers claim first and own their avatar notification
      if (result.committed && item && (item.resolution ?? null) === null) {
        recordAvatarUserAnswer(
          runtime,
          item.id,
          { askId: params.askId, answers: validation.answers, skipped: validation.skipped },
          'ask.answer'
        )
      }
      return result
    }
  }),

  defineMethod({
    name: 'ask.updatePartial',
    permission: 'workspace',
    params: AskUpdatePartialParams,
    handler: async (params, { runtime }) => {
      const { db, registry } = runtime.getAskServices()
      const row = db.getAsk(params.askId)
      if (row?.origin === 'handoff') {
        updatePartialHandoff(runtime, db, params.askId, params.partial)
      } else {
        registry.updatePartial(params.askId, params.partial)
      }
      return { ok: true as const }
    }
  }),

  defineMethod({
    name: 'ask.cancel',
    permission: 'workspace',
    params: AskCancelParams,
    handler: async (params, { runtime, caller, clientKind }) => {
      const { db, registry } = runtime.getAskServices()
      const row = db.getAsk(params.askId)
      if (
        row?.request_id.startsWith(AVATAR_FLOOR_REQUEST_ID_PREFIX) &&
        !hasUserTransportProvenance(caller, clientKind)
      ) {
        throw avatarFloorRequiresUser('cancelled')
      }
      if (row?.origin === 'handoff') {
        return cancelHandoff(runtime, db, params.askId)
      }
      registry.cancel(params.askId, 'agent')
      // Why: cancel() returns a bare CommitResult; waitChunk on the now-terminal ask resolves the
      // envelope immediately (its resolved-ask fast path) without reimplementing envelope-building.
      return registry.waitChunk(params.askId, 0, new AbortController().signal)
    }
  }),

  defineMethod({
    name: 'ask.snapshot',
    permission: 'workspace',
    params: AskSnapshotParams,
    handler: async (params, { runtime }) => {
      const { db, registry } = runtime.getAskServices()
      const epoch = registry.getEpoch()
      const { asks, maxSeq } = buildPendingSnapshot(db, epoch, params.paneKey)
      return { asks, seq: maxSeq, epoch }
    }
  }),

  defineStreamingMethod({
    name: 'ask.subscribe',
    permission: 'workspace',
    params: AskSubscribeParams,
    handler: async (params, { runtime, connectionId }, emit) => {
      const { db, registry } = runtime.getAskServices()
      const epoch = registry.getEpoch()
      const needsSnapshot = params.sinceSeq === undefined || params.epoch !== epoch

      await new Promise<void>((resolve) => {
        let liveMode = false
        const buffered: AskRegistryEvent[] = []
        const relay = (event: AskRegistryEvent): void => {
          if (liveMode) {
            emit({ type: 'event', event })
          } else {
            buffered.push(event)
          }
        }
        const unsubscribeRegistry = registry.onAskChanged(relay)
        const unsubscribeHandoff = onHandoffAskChanged(runtime, relay)

        // Why: everything below reads state after already listening live, so nothing published
        // between that read and now can be missed — only double-delivered, which the trailing
        // buffered-event filter below (seq > catchupThroughSeq) prevents.
        let catchupThroughSeq: number
        if (needsSnapshot) {
          const { asks, maxSeq } = buildPendingSnapshot(db, epoch)
          for (const event of asks) {
            emit({ type: 'snapshot', event })
          }
          catchupThroughSeq = maxSeq
          emit({ type: 'watermark', seq: catchupThroughSeq, epoch })
        } else {
          const sinceSeq = params.sinceSeq as number
          const missed = db.listSinceSeq(sinceSeq)
          for (const row of missed) {
            emit({ type: 'event', event: registryEventFromRow(row, epoch) })
          }
          catchupThroughSeq = missed.at(-1)?.seq ?? sinceSeq
        }
        for (const event of buffered) {
          if (event.seq > catchupThroughSeq) {
            emit({ type: 'event', event })
          }
        }
        buffered.length = 0
        liveMode = true

        const subscriptionId = `ask-${connectionId ?? 'inproc'}-${++askSubscriptionSeq}`
        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            unsubscribeRegistry()
            unsubscribeHandoff()
            emit({ type: 'end', reason: 'closed' })
            resolve()
          },
          connectionId
        )
      })
    }
  })
]
