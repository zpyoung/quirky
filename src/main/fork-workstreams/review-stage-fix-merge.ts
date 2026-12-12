import { emitSignal } from './pipeline-context'
import {
  commitPacket,
  findPacket,
  listPackets,
  packetKey,
  pushActivity,
  readFixView,
  stopPacket,
  type FixEnv
} from './review-stage-fix-env'
import type { MergeResult } from './scoped-worker'

export type MergeStepResult = { merged: number; halted: boolean }

export async function haltMainTree(env: FixEnv, reason: string): Promise<void> {
  emitSignal(
    env.ctx,
    env.wsId,
    'stage-main-tree-paused',
    `${env.stageId}:${env.ctx.now()}`,
    `Fix merges are paused: the main tree is ${reason}. Restore it, then the stage resumes.`,
    false
  )
}

/**
 * Merges accepted packets one at a time onto members whose integration head sat at green when the
 * step began. A moved or dirty main tree halts the step; member-busy leaves the packet for the
 * next pass.
 */
export async function mergeStep(env: FixEnv): Promise<MergeStepResult> {
  const first = readFixView(env)
  if (!first) {
    return { merged: 0, halted: false }
  }
  const { review } = first
  const settled = new Set(
    Object.entries(review.integrationHeadByMember).flatMap(([memberKey, head]) =>
      review.greenByMember[memberKey] === head ? [memberKey] : []
    )
  )
  const candidates = listPackets(review).filter(
    (ref) => ref.packet.record.status === 'accepted' && ref.packet.record.degraded === null
  )
  let merged = 0
  for (const ref of candidates) {
    const view = readFixView(env)
    const { memberKey } = ref.packet
    const target = env.targets.get(memberKey)
    const head = view?.review.integrationHeadByMember[memberKey]
    const live = view ? findPacket(view.review, ref) : null
    if (
      !target ||
      target.kind !== 'git' ||
      head === undefined ||
      !settled.has(memberKey) ||
      live?.record.status !== 'accepted'
    ) {
      continue
    }
    let result: MergeResult
    try {
      result = await env.worker.merge(live.record, {
        repoPath: target.path,
        integrationHead: head,
        isMemberBusy: () => env.ctx.deps.isMemberBusy?.(memberKey) ?? false
      })
    } catch (error) {
      await stopPacket(
        env,
        ref,
        `merge failed: ${error instanceof Error ? error.message : String(error)}`
      )
      continue
    }
    if ('mergeCommit' in result) {
      const { mergeCommit, record } = result
      const applied = await commitPacket(
        env,
        ref,
        () => record,
        (draft, draftReview, at) => {
          draftReview.integrationHeadByMember[memberKey] = mergeCommit
          pushActivity(
            draft,
            'stage-task-merged',
            `Fix packet ${ref.packet.id} merged`,
            packetKey(ref),
            at
          )
        }
      )
      if (applied) {
        merged += 1
        emitSignal(
          env.ctx,
          env.wsId,
          'stage-fix-packet-merged',
          `${env.stageId}:${packetKey(ref)}`,
          `Fix packet ${ref.packet.id} merged`,
          false
        )
      }
    } else if (result.error === 'conflict') {
      await stopPacket(env, ref, 'merge conflict: a scope lock was violated')
    } else if (result.error === 'branch-moved') {
      await stopPacket(env, ref, 'its branch moved after the audit')
    } else if (result.error !== 'member-busy') {
      await haltMainTree(
        env,
        result.error === 'main-tree-dirty' ? 'dirty' : 'not at its integration head'
      )
      return { merged, halted: true }
    }
  }
  return { merged, halted: false }
}
