import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ISSUE_CANCEL_REASONS, type IssueCancelReason } from '../../../../shared/issues/issue-types'
import { issueCancelReasonLabel } from './issue-display'

/** One menu item per cancel reason; canceling always needs one. */
export function IssueCancelReasonItems({
  onPick
}: {
  onPick: (reason: IssueCancelReason) => void
}): React.JSX.Element {
  return (
    <>
      {ISSUE_CANCEL_REASONS.map((reason) => (
        <DropdownMenuItem key={reason} onSelect={() => onPick(reason)}>
          {issueCancelReasonLabel(reason)}
        </DropdownMenuItem>
      ))}
    </>
  )
}
