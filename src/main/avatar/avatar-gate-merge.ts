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
  preview: HostedReviewMergeExpectation
})

export async function pinOutsiderMerge(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall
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
  const expected = preview.data.preview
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
