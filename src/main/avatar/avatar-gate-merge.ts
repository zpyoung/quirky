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

const MERGE_PREVIEW = z.object({
  status: z.literal('needs_confirmation'),
  preview: HostedReviewMergeExpectation.extend({
    reviewNumber: z.number().int().positive().optional()
  })
})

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
