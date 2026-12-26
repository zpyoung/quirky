import { z } from 'zod'
import { chatAssigneeSessionId } from '../../../../orchestration/chat-assignee'
import { isStructuredWorkerHandle } from '../../../../../../shared/structured-worker-handle'
import { latestWorkerFollowUp } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { isUserKeptWorkerTerminal } from '../../../../orchestration/worker-terminal-ownership'
import type { RpcContext } from '../../../core'
import { decideWorkerStartMode } from '../../orchestration-worker-start-mode'
import { resolveStructuredWorkerForDispatch } from '../../orchestration-structured-worker-lifecycle'
import { resolveOrchestrationCaller } from '../runs/run-scope'
import { startLocalWorker } from './local-worker-start'
import { recordedWorkerLaunch } from './worker-launch-preferences'
import { inspectWorkerTerminal } from './worker-observation'
import { resolveWorkerStartRun } from './worker-start-authority'
import { planClosedWorkerChat } from './worker-closed-chat'
import { chargeWorkerStart } from './worker-start-loop-charge'

const Receipt = z.object({
  dispatchId: z.string(),
  state: z.string(),
  lastError: z.string().nullish()
})
const FollowUp =
  'A follow-up from your coordinator is on its way to your new Dispatch mailbox. Read it with `quirky orchestration check`, then do that work. If it is not there yet, end your turn; mail will wake you.'

type FollowUpRequest = { dispatchId: string; from: string; devMode?: boolean }

const followUps = new WeakMap<
  QuirkyRuntimeService,
  Map<string, Promise<{ dispatchId: string } | null>>
>()

/** Keep a single launch per settled worker while concurrent sends converge on its successor. */
export async function reopenSettledWorker(
  context: RpcContext,
  args: FollowUpRequest
): Promise<{ dispatchId: string } | null> {
  const { runtime, orchestrationCaller: callerSession } = context
  const { from } = args
  const db = runtime.getOrchestrationDb()
  const id = latestWorkerFollowUp(db, args.dispatchId)
  const dispatch = db.getDispatchContextById(id)
  const worker = db.getWorkerDispatch(id)
  if (!dispatch || !worker || db.getFederatedDispatch(id)) {
    return null
  }
  const coordinator = resolveOrchestrationCaller(runtime, {
    callerTerminalHandle: from,
    callerSession
  })
  const { run, helperCreator } = resolveWorkerStartRun(runtime, {
    coordinator,
    from,
    callerSession,
    runId: dispatch.run_id
  })
  if (!run || dispatch.creator_dispatch_id !== (helperCreator?.id ?? null)) {
    throw new OrchestrationError(
      'consumer_fenced',
      'Only this worker’s coordinator or creating worker can start its follow-up.',
      { effectsApplied: false }
    )
  }

  let active = followUps.get(runtime)
  if (!active) {
    active = new Map()
    followUps.set(runtime, active)
  }
  const pending = active.get(args.dispatchId) ?? active.get(id)
  if (pending) {
    return pending
  }
  if (dispatch.status === 'pending' || dispatch.status === 'dispatched') {
    return id === args.dispatchId ? null : { dispatchId: id }
  }
  if (
    !['succeeded', 'failed', 'stopped', 'abandoned'].includes(worker.state) ||
    !worker.worktree_id
  ) {
    return null
  }

  const next = (async () => {
    const resource = db.getWorkerTerminalResourceByOwner(id)
    const launch = recordedWorkerLaunch(worker)
    const assignee = dispatch.assignee_handle
    const structured = resolveStructuredWorkerForDispatch(db, id)
    const chat = chatAssigneeSessionId(assignee)
    if (assignee && isStructuredWorkerHandle(assignee) && !structured) {
      throw new OrchestrationError(
        'dispatch_inactive',
        'The worker’s durable chat identity is missing. No replacement was started.'
      )
    }
    if (structured || chat) {
      await runtime.ensureStructuredAgentSessionHost()
    }
    const seen = await inspectWorkerTerminal(runtime, db, id)
    const releaseState = resource?.release_state
    if (
      releaseState === 'requested' ||
      releaseState === 'releasing' ||
      releaseState === 'unknown'
    ) {
      throw new OrchestrationError(
        'dispatch_inactive',
        'The worker’s release has not settled. No follow-up was started.'
      )
    }
    const canReuse =
      seen.exact &&
      (seen.status === 'live' || seen.addressable === true) &&
      releaseState !== 'released'
    const chatRoot = structured?.sessionId ?? chat
    const reopenedChat =
      !canReuse && chatRoot && worker.worktree_id
        ? planClosedWorkerChat(chatRoot, worker.worktree_id, structured)
        : undefined
    const terminal = canReuse || reopenedChat ? (seen.terminalHandle ?? assignee) : null
    if (!terminal && !launch?.agent) {
      throw new OrchestrationError(
        'dispatch_inactive',
        'The worker is unavailable and has no recorded launch to resume.',
        { effectsApplied: false }
      )
    }
    if (!terminal && (assignee || seen.status !== 'unattached' || resource)) {
      throw new OrchestrationError(
        'dispatch_inactive',
        'The worker’s original terminal conversation cannot be resumed here. Start a new worker explicitly rather than losing its history.',
        { effectsApplied: false }
      )
    }
    const params = {
      from,
      devMode: args.devMode,
      spec: FollowUp,
      taskTitle: 'Worker follow-up',
      worktree: `id:${worker.worktree_id}`,
      ...(terminal
        ? { terminal }
        : {
            agent: launch?.agent ?? undefined,
            model: launch?.model ?? undefined,
            effort: launch?.effort ?? undefined,
            ...(launch?.structured ? { surface: 'chat' as const } : {})
          }),
      ...(resource && isUserKeptWorkerTerminal(resource) ? { keepOpen: true } : {})
    }
    const charge = await chargeWorkerStart(context, db, params)
    const receipt = Receipt.safeParse(
      await charge(startLocalWorker, {
        params,
        runtime,
        db,
        run,
        coordinator,
        callerSession,
        helperCreator,
        followUpOf: id,
        reopenedChat,
        mode: decideWorkerStartMode({ params })
      })
    )
    if (
      !receipt.success ||
      !['ready', 'outcome_unknown', 'start_unknown'].includes(receipt.data.state)
    ) {
      throw new OrchestrationError(
        'dispatch_inactive',
        (receipt.success && receipt.data.lastError) ||
          'The worker follow-up did not start; no mail was sent.'
      )
    }
    return { dispatchId: receipt.data.dispatchId }
  })().finally(() => {
    active.delete(id)
  })
  active.set(id, next)
  return next
}
