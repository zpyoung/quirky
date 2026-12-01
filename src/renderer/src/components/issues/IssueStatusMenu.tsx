import { ChevronDown } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { IssueCancelReason, IssueStatus } from '../../../../shared/issues/issue-types'
import { IssueStatusIcon, ISSUE_STATUS_ORDER, issueStatusLabel } from './issue-display'
import { IssueCancelReasonItems } from './IssueCancelReasonItems'

type IssueStatusMenuProps = {
  status: IssueStatus
  disabled: boolean
  onChange: (status: IssueStatus, cancelReason?: IssueCancelReason) => void
}

/** Status picker; moving to Canceled asks for the reason first. Triage is never a target. */
export function IssueStatusMenu({
  status,
  disabled,
  onChange
}: IssueStatusMenuProps): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="xs" disabled={disabled} className="justify-start">
          <IssueStatusIcon status={status} />
          {issueStatusLabel(status)}
          <ChevronDown className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {ISSUE_STATUS_ORDER.filter((candidate) => candidate !== 'triage').map((candidate) =>
          candidate === 'canceled' ? (
            <DropdownMenuSub key={candidate}>
              <DropdownMenuSubTrigger>
                <IssueStatusIcon status={candidate} />
                {translate('issues.rail.cancelWithReason', 'Canceled…')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <IssueCancelReasonItems onPick={(reason) => onChange('canceled', reason)} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : (
            <DropdownMenuItem key={candidate} onSelect={() => onChange(candidate)}>
              <IssueStatusIcon status={candidate} />
              {issueStatusLabel(candidate)}
            </DropdownMenuItem>
          )
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
