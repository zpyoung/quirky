import { z } from 'zod'
import {
  defaultRequestDigest,
  type PreparedAvatarCall
} from '../../shared/avatar/avatar-verb-definition'
import {
  HostedReviewMerge,
  HostedReviewMergeExpectation
} from '../../shared/rpc-contract/hosted-review-verb-params'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import type { ResolvedAvatarTarget } from './avatar-target-resolution'
import type { actionRuleVerdict } from '../../shared/avatar/avatar-rules'
import {
  mergeRequestRestrictsWorktree,
  requestedAvatarMerges,
  requestedMergeForTarget
} from './avatar-user-request'

const MERGE_PREVIEW = z.object({
  status: z.literal('needs_confirmation'),
  preview: HostedReviewMergeExpectation.extend({
    reviewNumber: z.number().int().positive().optional()
  })
})

/** Direct merge commands constrain their target even when a standing rule would allow another. */
export async function prepareRequestedMerge(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall,
  resolved: ResolvedAvatarTarget | null,
  verdict: ReturnType<typeof actionRuleVerdict>
): Promise<{ call: PreparedAvatarCall; requestedByUser: boolean }> {
  if (verdict.kind === 'refused') {
    return { call, requestedByUser: false }
  }
  const direct =
    frame.bot === undefined &&
    frame.verb.name === 'hostedReview.merge' &&
    requestedAvatarMerges(frame.turn).length > 0
  const requested =
    frame.bot === undefined && resolved !== null && (verdict.kind === 'merge-not-allowed' || direct)
      ? await requestedMergeForTarget(frame.turn, svc.deps.rpc, resolved, verdict.kind === 'pass')
      : null
  if (
    direct &&
    requested === null &&
    (await mergeRequestRestrictsWorktree(frame.turn, svc.deps.rpc, frame.hostId))
  ) {
    throw svc.refuse(
      frame,
      'avatar_merge_not_allowed',
      'That is not the review your merge request names.'
    )
  }
  const fallbackNumbers =
    direct && verdict.kind === 'pass'
      ? requestedAvatarMerges(frame.turn).flatMap((request) =>
          request.reviewNumber === null ? [] : [request.reviewNumber]
        )
      : []
  const pinned = requested ?? (fallbackNumbers.length > 0 ? fallbackNumbers : null)
  return pinned === null
    ? { call, requestedByUser: false }
    : {
        call: (await pinRequestedMerge(svc, frame, call, pinned)).call,
        requestedByUser: requested !== null
      }
}

/** Pins an outsider's approved merge to the exact review shown on its card. */
export function pinOutsiderMerge(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall
) {
  return pinMerge(svc, frame, call, null)
}

/** Pins a direct request only when its requested PR number matches the provider's preview. */
export function pinRequestedMerge(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall,
  requested: readonly number[] | 'current-review'
) {
  return pinMerge(svc, frame, call, requested)
}

async function pinMerge(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall,
  requested: readonly number[] | 'current-review' | null
) {
  const { worktree, method } = HostedReviewMerge.parse(call.params)
  const preview = MERGE_PREVIEW.safeParse(
    await svc.deps.rpc.call(frame.hostId, call.method, {
      worktree,
      ...(method === undefined ? {} : { method }),
      confirm: false
    })
  )
  if (!preview.success) {
    throw svc.refuse(frame, 'avatar_state_changed', 'No mergeable review could be pinned.')
  }
  if (
    requested !== null &&
    requested !== 'current-review' &&
    (preview.data.preview.reviewNumber === undefined ||
      !requested.includes(preview.data.preview.reviewNumber))
  ) {
    throw svc.refuse(
      frame,
      'avatar_merge_not_allowed',
      'This is not the review you asked to merge.'
    )
  }
  const expected = HostedReviewMergeExpectation.parse(preview.data.preview)
  const params = { worktree, ...(method === undefined ? {} : { method }), expected }
  // Older peers must reject the request rather than ignore the pin.
  const pinnedMethod = 'hostedReview.mergePinned'
  return {
    call: {
      ...call,
      method: pinnedMethod,
      params,
      requestDigest: defaultRequestDigest(pinnedMethod, params)
    },
    details: [
      `${expected.action === 'enqueue' ? 'Enqueue' : 'Merge'} ${expected.url} at commit ${expected.headSha}`,
      ...(expected.mergeMethod === null ? [] : [`Merge method: ${expected.mergeMethod}`])
    ]
  }
}
