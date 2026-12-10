import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft
} from 'lucide-react-native'
import type { PRState } from '../../../../src/shared/github/pull-request-types'

const STATE_ICON = {
  open: GitPullRequest,
  closed: GitPullRequestClosed,
  merged: GitMerge,
  draft: GitPullRequestDraft
}

export function MobilePrStateIcon({
  state,
  color,
  size = 15
}: {
  state: PRState
  color: string
  size?: number
}) {
  const Icon = STATE_ICON[state]
  return <Icon color={color} size={size} strokeWidth={2} />
}
