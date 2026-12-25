import { AVATAR_REVIEWED_CHANGE_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { approvalCommandNeedsReview } from '../../../../shared/needs-you/approval-command-review'
import type { NeedsYouItem } from '../../../../shared/needs-you/needs-you-types'
import type { RpcContext } from '../core'
import { hasRuntimePairedProvenance } from '../user-transport-provenance'

/**
 * Paired desktops may predate the review gate, so clipped approvals stay source-only there, as does
 * a reviewed change on any client that would offer to approve it without showing it.
 */
export function projectNeedsYouApproval(
  item: NeedsYouItem,
  context: Pick<RpcContext, 'caller' | 'clientKind' | 'clientCapabilities'>
): NeedsYouItem {
  if (
    item.review !== undefined &&
    context.clientKind !== undefined &&
    !context.clientCapabilities?.includes(AVATAR_REVIEWED_CHANGE_CAPABILITY)
  ) {
    return { ...item, answerOptions: [], answerShape: 'none' }
  }
  if (
    hasRuntimePairedProvenance(context.caller, context.clientKind) &&
    item.answerShape === 'allow-deny' &&
    approvalCommandNeedsReview(item.command)
  ) {
    return { ...item, answerOptions: [], answerShape: 'none' }
  }
  return item
}
