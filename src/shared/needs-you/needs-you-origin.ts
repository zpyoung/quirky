import type { InboxItem, InboxItemKind } from '../avatar/avatar-types'

export const NEEDS_YOU_ORIGIN_LABELS: Record<InboxItemKind, string> = {
  'workstream-decision': 'Workstream decision',
  'workstream-escalation': 'Workstream question',
  'heimdall-approval': 'Watcher approval',
  'heimdall-escalation': 'Watcher question',
  'loop-needs-you': 'Loop question',
  'loop-paused': 'Paused loop',
  'loop-cap': 'Loop limit',
  ask: 'Question',
  failed: 'Agent failure',
  finished: 'Agent update',
  reopened: 'Reopened question',
  permission: 'Permission request',
  'chat-prompt': 'Chat request',
  approval: 'Approval request',
  'agent-finished': 'Agent update',
  'ci-failing': 'Failing checks',
  'pr-ready': 'Pull request',
  'pr-merged': 'Merged pull request'
}

/** Names an item's origin without substituting routing identifiers for missing display names. */
export function needsYouOriginNames(
  item: Pick<InboxItem, 'kind' | 'origin'>,
  fallback = NEEDS_YOU_ORIGIN_LABELS[item.kind]
): { place: string; agent: string | null; project: string | null } {
  const origin = item.origin
  const agent = origin?.agentLabel?.trim() || null
  const project = origin?.projectLabel?.trim() || null
  const place =
    origin?.workstreamLabel?.trim() ||
    origin?.loopLabel?.trim() ||
    origin?.workspaceLabel?.trim() ||
    agent ||
    project ||
    fallback
  return {
    place,
    agent: agent === place ? null : agent,
    project: project === place ? null : project
  }
}
