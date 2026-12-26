import type { HandoffManifest } from '../../packages/plugin-sdk/handoff'
import type { RefereeRecord } from '../../packages/plugin-sdk/referee'
import type { AdaptiveIterationDetail } from './adaptive-iteration-detail'
import type {
  IterationRecord,
  LoopCreateInput,
  LoopEditPatch,
  LoopSnapshot,
  QueueOp
} from './loop-types'

export const LOOPS_CHANNELS = {
  create: 'loops:create',
  list: 'loops:list',
  get: 'loops:get',
  pause: 'loops:pause',
  resume: 'loops:resume',
  stop: 'loops:stop',
  steer: 'loops:steer',
  edit: 'loops:edit',
  queue: 'loops:queue',
  bindTab: 'loops:bindTab',
  detach: 'loops:detach',
  openTab: 'loops:openTab',
  iterations: 'loops:iterations'
} as const

export const LOOPS_CHANGED_CHANNEL = 'loops:changed' as const

/** A finished iteration plus the tail of the agent's output, which `IterationRecord` omits. */
export type IterationDetail = IterationRecord & {
  outputTail: string | null
  /** What the worker inherited; absent without a handoff policy and on older hosts. */
  handoff?: HandoffManifest
  /** What was advised after it; absent without a referee and on older hosts. */
  referee?: RefereeRecord
  /** Adaptive loops only. */
  adaptive?: AdaptiveIterationDetail
}

export type LoopsApi = {
  create: (input: LoopCreateInput) => Promise<LoopSnapshot>
  list: (filter?: { worktreeId?: string }) => Promise<LoopSnapshot[]>
  get: (loopId: string) => Promise<LoopSnapshot>
  pause: (loopId: string, mode: 'after-iteration') => Promise<LoopSnapshot>
  resume: (
    loopId: string,
    opts?: { addIterations?: number; expectedRevision?: number }
  ) => Promise<LoopSnapshot>
  stop: (
    loopId: string,
    mode: 'after-iteration' | 'now',
    opts?: { expectedRevision?: number }
  ) => Promise<LoopSnapshot>
  steer: (loopId: string, text: string) => Promise<LoopSnapshot>
  edit: (
    loopId: string,
    patch: LoopEditPatch,
    opts?: { expectedRevision?: number }
  ) => Promise<LoopSnapshot>
  queue: (loopId: string, op: QueueOp) => Promise<LoopSnapshot>
  bindTab: (loopId: string, tab: { tabId: string; paneKey: string }) => Promise<LoopSnapshot>
  detach: (loopId: string) => Promise<LoopSnapshot>
  openTab: (loopId: string) => Promise<LoopSnapshot>
  iterations: (loopId: string, opts?: { limit?: number }) => Promise<IterationDetail[]>
  onChanged: (listener: (snapshot: LoopSnapshot) => void) => () => void
}
