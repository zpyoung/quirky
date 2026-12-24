import { approvalCommandNeedsReview } from '../../../../shared/needs-you/approval-command-review'
import type { NeedsYouItem } from '../../../../shared/needs-you/needs-you-types'
import type { RpcContext } from '../core'
import { hasRuntimePairedProvenance } from '../user-transport-provenance'

/** Paired desktops may predate the review gate, so clipped approvals stay source-only there. */
export function projectNeedsYouApproval(
  item: NeedsYouItem,
  context: Pick<RpcContext, 'caller' | 'clientKind'>
): NeedsYouItem {
  if (
    hasRuntimePairedProvenance(context.caller, context.clientKind) &&
    item.answerShape === 'allow-deny' &&
    approvalCommandNeedsReview(item.command)
  ) {
    return { ...item, answerOptions: [], answerShape: 'none' }
  }
  return item
}
