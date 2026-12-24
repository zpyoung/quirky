import { z } from 'zod'
import { errorMessage } from '../../shared/error-message'
import {
  AvatarWorktreeRemoveBatchArgs,
  AvatarWorktreeRemovalCandidate,
  avatarWorktreeRemovalBlocker,
  avatarWorktreeRemovalFingerprint
} from '../../shared/avatar/avatar-worktree-removal'
import { findAvatarVerb } from '../../shared/avatar/avatar-verbs'
import type { AvatarFloorReason } from './avatar-floor-hold'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { planRpcCall, type RpcPlan } from './avatar-gate-rpc-plan'
import { dispatchPlan, recheckAfterApproval } from './avatar-gate-dispatch'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'

const SCAN = z.looseObject({ candidates: z.array(z.unknown()) })
const REMOVED = z.looseObject({ removed: z.literal(true) })

type BatchRow = { worktree: string; outcome: 'removed' | 'kept' | 'unconfirmed'; reason?: string }
type Removal = { frame: CallFrame; plan: RpcPlan; candidate: AvatarWorktreeRemovalCandidate }

/** Cancels a batch's approval and pending host request with either its MCP call or its turn. */
export class AvatarWorktreeBatchCalls {
  private readonly calls = new Map<string, Set<AbortController>>()

  /** Runs one batch only while its avatar turn remains active. */
  async run(
    svc: AvatarGateServices,
    frame: CallFrame,
    args: unknown
  ): Promise<{ rows: BatchRow[] }> {
    if (frame.turn === null) {
      throw svc.refuse(frame, 'avatar_verb_refused', 'Cleanup needs an active avatar turn.')
    }
    const turnId = frame.turn.turnId
    const controller = new AbortController()
    const abort = (): void => controller.abort()
    frame.signal?.addEventListener('abort', abort, { once: true })
    if (frame.signal?.aborted) {
      controller.abort()
    }
    const pending = this.calls.get(turnId) ?? new Set<AbortController>()
    pending.add(controller)
    this.calls.set(turnId, pending)
    try {
      return await removeWorktreeBatch(svc, { ...frame, signal: controller.signal }, args)
    } finally {
      frame.signal?.removeEventListener('abort', abort)
      pending.delete(controller)
      if (pending.size === 0) {
        this.calls.delete(turnId)
      }
    }
  }

  /** Stops every outstanding batch on a completed or cancelled turn. */
  endTurn(turnId: string): void {
    for (const controller of this.calls.get(turnId) ?? []) {
      controller.abort()
    }
    this.calls.delete(turnId)
  }
}

function assertCurrent(svc: AvatarGateServices, frame: CallFrame): void {
  if (
    frame.signal?.aborted ||
    svc.deps.session.currentSessionId() !== frame.sessionId ||
    svc.deps.session.currentTurn()?.turnId !== frame.turn?.turnId
  ) {
    throw svc.refuse(
      frame,
      'avatar_floor_cancelled',
      'Cleanup stopped. No further worktrees were removed.'
    )
  }
}

/** One approval covers only the listed, verified checkouts; every removal keeps its own gate and host recheck. */
async function removeWorktreeBatch(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): Promise<{ rows: BatchRow[] }> {
  const parsed = AvatarWorktreeRemoveBatchArgs.safeParse(rawArgs)
  if (!parsed.success) {
    throw svc.refuse(frame, 'invalid_args', parsed.error.message)
  }
  const verb = findAvatarVerb('worktree.rm')
  if (verb?.binding !== 'rpc') {
    throw svc.refuse(frame, 'avatar_verb_refused', 'Worktree removal is unavailable.')
  }
  const rows: BatchRow[] = []
  const plans = new Map<string, { frame: CallFrame; plan: RpcPlan }>()
  for (const selector of new Set(parsed.data.worktrees)) {
    assertCurrent(svc, frame)
    try {
      const resolved = await svc.resolveTarget(frame, {
        kind: 'worktree',
        id: selector,
        hostId: frame.hostId,
        repoId: null
      })
      svc.applyActionRules({ ...frame, target: resolved.target }, resolved.context)
      const worktree = resolved.target.id
      if (plans.has(worktree)) {
        continue
      }
      const child: CallFrame = {
        ...frame,
        verb,
        target: resolved.target,
        reviewedWorktreeBatch: true
      }
      const plan = await planRpcCall(svc, child, verb, { worktree: `id:${worktree}` })
      plans.set(worktree, { frame: child, plan })
    } catch (error) {
      rows.push({ worktree: selector, outcome: 'kept', reason: errorMessage(error) })
    }
  }
  if (plans.size === 0) {
    return { rows }
  }
  assertCurrent(svc, frame)
  const scan = SCAN.parse(
    await svc.deps.rpc.call(
      frame.hostId,
      'workspaceCleanup.scan',
      {
        worktreeIds: [...plans.keys()],
        forRemoval: true
      },
      frame.signal
    )
  )
  const candidates = scan.candidates.flatMap((value) => {
    const candidate = AvatarWorktreeRemovalCandidate.safeParse(value)
    return candidate.success ? [candidate.data] : []
  })
  const removals: Removal[] = []
  const names = new Map(
    candidates.map((candidate) => [
      candidate.worktreeId,
      `${candidate.repoName} / ${candidate.displayName || candidate.branch}`
    ])
  )
  for (const [worktree, entry] of plans) {
    const matches = candidates.filter((candidate) => candidate.worktreeId === worktree)
    const candidate = matches.length === 1 ? matches[0] : undefined
    const reason =
      candidate === undefined
        ? 'Quirky could not check whether this one is safe to remove, so it stays.'
        : avatarWorktreeRemovalBlocker(candidate)
    if (candidate === undefined || reason !== null) {
      rows.push({ worktree, outcome: 'kept', reason: reason ?? 'Removal could not be verified.' })
      continue
    }
    removals.push({ ...entry, candidate })
  }
  if (removals.length === 0) {
    return { rows }
  }
  const reasons = new Set<AvatarFloorReason>(['destructive'])
  for (const removal of removals) {
    for (const reason of removal.plan.reasons) {
      reasons.add(reason)
    }
  }
  assertCurrent(svc, frame)
  await svc.floor(frame, [...reasons], {
    summary: `Remove ${removals.length === 1 ? 'this merged worktree' : `these ${removals.length} merged worktrees`} from Quirky and git`,
    commands: [],
    worktreeId: null,
    verified: {
      display: [
        `Host: ${frame.hostId}`,
        ...removals.map(
          ({ candidate }) =>
            `${candidate.repoName} / ${candidate.displayName || candidate.branch}\n${candidate.worktreeId}`
        ),
        'Checked as merged, with no unsaved or unique local files at risk. Ignored build output and logs are deleted without being listed. Each is checked again before removal. Changed or unsafe worktrees stay and are reported. This approves only the worktrees listed above.',
        ...(rows.length === 0
          ? []
          : [
              `Keeping ${rows.length} ${rows.length === 1 ? 'worktree' : 'worktrees'} (nothing inside them will be deleted):`,
              ...rows.map(
                (row) =>
                  `${names.get(row.worktree) ?? row.worktree}\n${row.worktree}\n${row.reason}`
              )
            ])
      ]
    }
  })
  for (const removal of removals) {
    assertCurrent(svc, frame)
    const { candidate, frame: child } = removal
    const worktree = candidate.worktreeId
    let dispatched = false
    let removed = false
    try {
      const plan = await recheckAfterApproval(
        svc,
        child,
        verb,
        { worktree: `id:${worktree}` },
        removal.plan
      )
      if (plan.resolved !== null) {
        svc.applyActionRules({ ...frame, target: plan.resolved.target }, plan.resolved.context)
      }
      assertCurrent(svc, frame)
      dispatched = true
      const result = await dispatchPlan(svc, child, {
        ...plan,
        call: {
          ...plan.call,
          params: {
            worktree: `id:${worktree}`,
            hostId: AVATAR_LOCAL_HOST_ID,
            cleanupFingerprint: avatarWorktreeRemovalFingerprint(candidate),
            waitForBackgroundRemoval: true
          }
        }
      })
      if (!REMOVED.safeParse(result).success) {
        rows.push({
          worktree,
          outcome: 'unconfirmed',
          reason: 'The host did not confirm removal. Check its workspace list before retrying.'
        })
        continue
      }
      removed = true
      svc.deps.stores.log.append({
        kind: 'action',
        target: child.target,
        body: { verb: verb.name, method: 'worktree.rm', host: frame.hostId, batch: true }
      })
      if (child.target !== null) {
        svc.deps.stores.targets.deactivate(child.target)
      }
      if (plan.releaseItem !== null) {
        await svc.deps.hold.release([plan.releaseItem.id], 'resolved-elsewhere')
      }
      rows.push({ worktree, outcome: 'removed' })
    } catch (error) {
      assertCurrent(svc, frame)
      const refusedBeforeRemoval =
        error instanceof AvatarRpcCallError && error.code === 'invalid_argument'
      rows.push({
        worktree,
        outcome: removed ? 'removed' : dispatched && !refusedBeforeRemoval ? 'unconfirmed' : 'kept',
        reason: errorMessage(error)
      })
    }
  }
  return { rows }
}
