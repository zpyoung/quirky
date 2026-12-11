import { z } from 'zod'
import { WatcherCommandResultSchema } from '../../shared/fork-heimdall/fleet-types'
import { AutomationSchedulerOwnerSchema } from '../../shared/fork-heimdall/watcher-types'
import { LoopStateSchema } from '../../shared/fork-loops/loop-types'
import type { AvatarTarget, AvatarTargetKind } from '../../shared/avatar/avatar-types'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import { isLocalAvatarHost, type AvatarRpcPort } from './avatar-rpc-port'
import type { AvatarTargetStore } from './avatar-target-store'

type TargetRef = { kind: AvatarTargetKind; id: string }

const LOOP_METHODS: ReadonlySet<string> = new Set([
  'loops:pause',
  'loops:resume',
  'loops:stop',
  'loops:steer',
  'loops:edit',
  'loops:queue'
])
const WORKTREE_METHODS: ReadonlySet<string> = new Set([
  'worktree.rm',
  'worktree.sleep',
  'hostedReview.merge'
])
const AUTOMATION_METHODS: ReadonlySet<string> = new Set([
  'automation.update',
  'automation.runNow',
  'automation.delete'
])
const WORKSTREAM_READS: ReadonlySet<string> = new Set([
  'workstream.get',
  'workstream.list',
  'workstream.log',
  'workstream.readDoc',
  'workstream.decisionList',
  'workstream.closePreview',
  'workstream.create'
])

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** A worktree selector names its id either bare or as `id:<id>`. */
function selectorId(value: unknown): string | null {
  const selector = text(value)
  return selector?.startsWith('id:') ? selector.slice('id:'.length) : selector
}

function ref(kind: AvatarTargetKind, id: string | null): TargetRef[] {
  return id === null ? [] : [{ kind, id }]
}

function refsOf(method: string, params: Record<string, unknown>): TargetRef[] {
  if (LOOP_METHODS.has(method)) {
    return ref('loop', text(params.loopId))
  }
  if (WORKTREE_METHODS.has(method)) {
    return ref('worktree', selectorId(params.worktree))
  }
  if (AUTOMATION_METHODS.has(method)) {
    return ref('automation', text(params.id))
  }
  if (method === 'heimdall:command') {
    const target = record(params.target)
    return target?.connectionId === null && target.pairingRevision === null
      ? ref('watcher', text(target.watcherId))
      : []
  }
  if (method.startsWith('workstream.') && !WORKSTREAM_READS.has(method)) {
    return ref('workstream', text(params.id) ?? text(params.workstreamId))
  }
  return []
}

/**
 * The avatar targets a mutation acts on, read from its RPC params, on the host it ran on. Empty
 * for methods that never touch a loop, watcher, workstream, worktree or automation.
 */
export function avatarMutationTargets(
  method: string,
  params: unknown,
  hostId: string
): AvatarTarget[] {
  const fields = record(params)
  if (fields === null) {
    return []
  }
  return refsOf(method, fields).map(({ kind, id }) => ({ kind, id, hostId, repoId: null }))
}

/** True when the mutation leaves its target terminal: stopped, removed, closed or deleted. */
export function endsAvatarTarget(method: string, params: unknown): boolean {
  switch (method) {
    case 'loops:stop':
    case 'worktree.rm':
    case 'automation.delete':
    case 'workstream.closeCommit':
    case 'workstream.oneOffStop':
      return true
    case 'heimdall:command':
      return record(record(params)?.command)?.kind === 'delete'
    default:
      return false
  }
}

const LOOP_STATE = z.looseObject({
  id: z.string().min(1),
  state: LoopStateSchema
})
const WATCHER_ENROLLMENT = z.looseObject({
  watcherId: z.string().min(1),
  createdAtMs: z.number().int().nonnegative(),
  executionHostId: z.string().min(1),
  schedulerOwner: AutomationSchedulerOwnerSchema,
  terminalAtMs: z.number().int().nonnegative().nullable()
})
const WATCHER_ENTRY = z.looseObject({ enrollment: WATCHER_ENROLLMENT })
const WATCHER_DETAIL = z.looseObject({
  watcher: z.looseObject({
    entry: WATCHER_ENTRY,
    contact: z.literal('live'),
    readOnlyReason: z.null(),
    target: z.looseObject({
      watcherId: z.string(),
      connectionId: z.null(),
      pairingRevision: z.null()
    })
  })
})
const WORKSTREAM_STATE = z.looseObject({
  workstream: z.looseObject({
    id: z.string().min(1),
    ownerHostId: z.literal('local'),
    runId: z.string().min(1),
    archivedAt: z.iso.datetime().nullable()
  })
})

export function watcherGeneration(
  enrollment: Pick<
    z.infer<typeof WATCHER_ENROLLMENT>,
    'createdAtMs' | 'executionHostId' | 'schedulerOwner'
  >
): string {
  return JSON.stringify([
    enrollment.createdAtMs,
    enrollment.executionHostId,
    enrollment.schedulerOwner
  ])
}

export function hasAvatarLifecycle(kind: AvatarTargetKind): boolean {
  return kind === 'loop' || kind === 'watcher' || kind === 'workstream'
}

export function appliedWatcherCommand(result: unknown): boolean {
  return WatcherCommandResultSchema.safeParse(result).data?.status === 'applied'
}

export function avatarReadTarget(method: string, params: unknown): TargetRef | null {
  if (method !== 'loops:get' && method !== 'heimdall:detail' && method !== 'workstream.get') {
    return null
  }
  const fields = record(params)
  if (fields === null) {
    return null
  }
  switch (method) {
    case 'loops:get':
      return typeof fields.loopId === 'string' ? { kind: 'loop', id: fields.loopId } : null
    case 'heimdall:detail':
      return typeof fields.watcherId === 'string' &&
        fields.connectionId === null &&
        fields.pairingRevision === null
        ? { kind: 'watcher', id: fields.watcherId }
        : null
    case 'workstream.get':
      return typeof fields.id === 'string' ? { kind: 'workstream', id: fields.id } : null
    default:
      return null
  }
}

type LifecycleState = { id: string; generation: string; ended: boolean }

export function avatarLifecycleState(
  kind: AvatarTargetKind,
  result: unknown,
  source: 'read' | 'create' = 'read'
): LifecycleState | null {
  switch (kind) {
    case 'loop': {
      const loop = LOOP_STATE.safeParse(result)
      return loop.success
        ? {
            id: loop.data.id,
            generation: loop.data.id,
            ended: loop.data.state === 'completed' || loop.data.state === 'stopped'
          }
        : null
    }
    case 'watcher': {
      const detail = source === 'read' ? WATCHER_DETAIL.safeParse(result).data : undefined
      const enrollment =
        source === 'create'
          ? WATCHER_ENTRY.safeParse(record(result)?.entry).data?.enrollment
          : detail?.watcher.entry.enrollment
      if (
        enrollment === undefined ||
        (source === 'read' && detail?.watcher.target.watcherId !== enrollment.watcherId)
      ) {
        return null
      }
      return {
        id: enrollment.watcherId,
        generation: watcherGeneration(enrollment),
        ended: enrollment.terminalAtMs !== null
      }
    }
    case 'workstream': {
      const parsed = WORKSTREAM_STATE.safeParse(result)
      if (!parsed.success) {
        return null
      }
      const { id, runId, archivedAt } = parsed.data.workstream
      return { id, generation: runId, ended: archivedAt !== null }
    }
    default:
      return null
  }
}

/** Only a response on the tracked pairing can prove lifecycle for a paired target. */
export function isCurrentAvatarTargetOwner(
  rpc: Pick<AvatarRpcPort, 'pairedWorkspaceHost'>,
  hostId: string,
  pairingRevision: number | undefined
): boolean {
  return isLocalAvatarHost(hostId)
    ? pairingRevision === undefined
    : pairingRevision !== undefined &&
        rpc.pairedWorkspaceHost?.(hostId)?.revision === pairingRevision
}

export function settleAvatarTarget(
  stores: AvatarTargetStore,
  target: TargetRef & { hostId: string },
  generation: string,
  pairingRevision?: number
): void {
  const active = stores.findActive(target)
  if (active?.generation === generation && active.pairingRevision === pairingRevision) {
    stores.deactivate(target)
  }
}

export function settleAvatarOwnerRead(
  stores: AvatarTargetStore,
  rpc: Pick<AvatarRpcPort, 'pairedWorkspaceHost'>,
  target: TargetRef & { hostId: string },
  result: unknown,
  pairingRevision?: number
): void {
  const state = avatarLifecycleState(target.kind, result)
  if (
    state?.ended &&
    state.id === target.id &&
    isCurrentAvatarTargetOwner(rpc, target.hostId, pairingRevision)
  ) {
    settleAvatarTarget(stores, target, state.generation, pairingRevision)
  }
}

/** One exact, revision-fenced read after a successful human mutation, never a sweep. */
export async function readAvatarLifecycle(
  rpc: Pick<AvatarRpcPort, 'call'>,
  target: TargetRef & { hostId: string },
  pairingRevision?: number
): Promise<LifecycleState | null> {
  const { id, hostId } = target
  const read = (method: string, params: unknown): Promise<unknown> =>
    pairingRevision === undefined
      ? rpc.call(hostId, method, params)
      : rpc.call(hostId, method, params, pairingRevision)
  try {
    switch (target.kind) {
      case 'loop':
        return avatarLifecycleState('loop', await read('loops:get', { loopId: id }))
      case 'watcher':
        return avatarLifecycleState(
          'watcher',
          await read('heimdall:detail', localWatcherTarget(id))
        )
      case 'workstream':
        return avatarLifecycleState('workstream', await read('workstream.get', { id }))
      default:
        return null
    }
  } catch {
    return null
  }
}
