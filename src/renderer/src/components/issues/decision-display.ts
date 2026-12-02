import { translate } from '@/i18n/i18n'
import type { DecisionStatus } from '../../../../shared/issues/issue-types'

export function decisionStatusLabel(status: DecisionStatus): string {
  switch (status) {
    case 'proposed':
      return translate('issues.decisions.status.proposed', 'Proposed')
    case 'accepted':
      return translate('issues.decisions.status.accepted', 'Accepted')
    case 'rejected':
      return translate('issues.decisions.status.rejected', 'Rejected')
    case 'superseded':
      return translate('issues.decisions.status.superseded', 'Superseded')
  }
}

export function decisionStatusBadgeVariant(
  status: DecisionStatus
): 'default' | 'secondary' | 'outline' {
  if (status === 'accepted') {
    return 'default'
  }
  return status === 'proposed' ? 'secondary' : 'outline'
}
