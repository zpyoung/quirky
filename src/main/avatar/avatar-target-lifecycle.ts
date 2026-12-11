import { z } from 'zod'
import type { AvatarTarget, AvatarTargetKind } from '../../shared/avatar/avatar-types'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import { isAvatarNotFoundError, type AvatarRpcPort } from './avatar-rpc-port'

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
    return ref('watcher', text(record(params.target)?.watcherId))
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
      return true
    case 'heimdall:command':
      return record(record(params)?.command)?.kind === 'delete'
    default:
      return false
  }
}

const LOOP_STATE = z.looseObject({ id: z.string(), state: z.string() })
const WATCHER_STATE = z.looseObject({
  watcher: z.looseObject({
    entry: z.looseObject({
      enrollment: z.looseObject({ watcherId: z.string(), terminalAtMs: z.number().nullish() })
    })
  })
})
const WORKSTREAM_STATE = z.looseObject({
  workstream: z.looseObject({ id: z.string(), archivedAt: z.string().nullish() })
})

/** Positive owner-host evidence that a tracked target stopped, not a failed read. */
export async function avatarTargetEnded(
  rpc: Pick<AvatarRpcPort, 'call'>,
  target: Pick<AvatarTarget, 'kind' | 'id' | 'hostId'>
): Promise<boolean> {
  const { id, hostId } = target
  try {
    switch (target.kind) {
      case 'loop': {
        const loop = LOOP_STATE.parse(await rpc.call(hostId, 'loops:get', { loopId: id }))
        return loop.id === id && (loop.state === 'completed' || loop.state === 'stopped')
      }
      case 'watcher': {
        const { watcher } = WATCHER_STATE.parse(
          await rpc.call(hostId, 'heimdall:detail', localWatcherTarget(id))
        )
        const { enrollment } = watcher.entry
        return enrollment.watcherId === id && enrollment.terminalAtMs != null
      }
      case 'workstream': {
        const { workstream } = WORKSTREAM_STATE.parse(
          await rpc.call(hostId, 'workstream.get', { id })
        )
        return workstream.id === id && workstream.archivedAt != null
      }
      default:
        return false
    }
  } catch (error) {
    return isAvatarNotFoundError(error)
  }
}
