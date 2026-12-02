import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ISSUE_CANCEL_REASONS, type IssueCancelReason } from '../../../../shared/issues/issue-types'
import { issueCancelReasonLabel } from './issue-display'

/** One menu item per cancel reason; canceling always needs one. */
export function IssueCancelReasonItems({
  onPick,
  reasons = ISSUE_CANCEL_REASONS
}: {
  onPick: (reason: IssueCancelReason) => void
  reasons?: readonly IssueCancelReason[]
}): React.JSX.Element {
  return (
    <>
      {reasons.map((reason) => (
        <DropdownMenuItem key={reason} onSelect={() => onPick(reason)}>
          {issueCancelReasonLabel(reason)}
        </DropdownMenuItem>
      ))}
    </>
  )
}
