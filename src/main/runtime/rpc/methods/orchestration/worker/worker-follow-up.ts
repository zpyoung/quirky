import { z } from 'zod'
import { chatAssigneeSessionId } from '../../../../orchestration/chat-assignee'
import { latestWorkerFollowUp } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { OrchestrationSessionCaller } from '../../../../orchestration/orchestration-caller-identity'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { isUserKeptWorkerTerminal } from '../../../../orchestration/worker-terminal-ownership'
import { decideWorkerStartMode } from '../../orchestration-worker-start-mode'
import { resolveStructuredWorkerForDispatch } from '../../orchestration-structured-worker-lifecycle'
import { resolveOrchestrationCaller } from '../runs/run-scope'
import { startLocalWorker } from './local-worker-start'
import { recordedWorkerLaunch } from './worker-launch-preferences'
import { inspectWorkerTerminal } from './worker-observation'
import { resolveWorkerStartRun } from './worker-start-authority'

const Receipt = z.object({
  dispatchId: z.string(),
  state: z.string(),
  lastError: z.string().nullish()
})
const FollowUp =
  'A follow-up from your coordinator is on its way to your new Dispatch mailbox. Read it with `quirky orchestration check`, then do that work. If it is not there yet, end your turn; mail will wake you.'

type FollowUpRequest = {
  runtime: QuirkyRuntimeService
  dispatchId: string
  from: string
  callerSession?: OrchestrationSessionCaller
  devMode?: boolean
}

const followUps = new WeakMap<
  QuirkyRuntimeService,
  Map<string, Promise<{ dispatchId: string } | null>>
>()

/** Keep a single launch per settled worker while concurrent sends converge on its successor. */
export async function reopenSettledWorker(
  args: FollowUpRequest
): Promise<{ dispatchId: string } | null> {
  const { runtime, from, callerSession } = args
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
    if (structured) {
      await runtime.ensureStructuredAgentSessionHost()
    }
    const seen = await inspectWorkerTerminal(runtime, db, id)
    const canReuse =
      seen.exact &&
      seen.status === 'live' &&
      !['requested', 'releasing', 'unknown', 'released'].includes(resource?.release_state ?? '')
    const terminal = canReuse ? (seen.terminalHandle ?? assignee) : null
    if (!terminal && !launch?.agent) {
      throw new OrchestrationError(
        'dispatch_inactive',
        'The worker is unavailable and has no recorded launch to resume.',
        { effectsApplied: false }
      )
    }
    if (
      !terminal &&
      seen.status !== 'exited' &&
      resource?.release_state !== 'released' &&
      seen.status !== 'unattached'
    ) {
      throw new OrchestrationError(
        'dispatch_inactive',
        'The worker host could not prove whether this worker is still live. No replacement was started.',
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
            ...(launch?.structured || structured || chatAssigneeSessionId(assignee)
              ? { surface: 'chat' as const }
              : {})
          }),
      ...(resource && isUserKeptWorkerTerminal(resource) ? { keepOpen: true } : {})
    }
    const receipt = Receipt.safeParse(
      await startLocalWorker({
        params,
        runtime,
        db,
        run,
        coordinator,
        callerSession,
        helperCreator,
        followUpOf: id,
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
