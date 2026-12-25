import { parseHoldKey } from '../../../../../shared/avatar/avatar-hold-keys'
import type { InboxItem } from '../../../../../shared/avatar/avatar-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'

/** Kinds a remote host answers itself, so the avatar's pane opens them there instead. */
const ANSWERED_ON_SOURCE_KINDS: ReadonlySet<InboxItem['kind']> = new Set(['heimdall-approval'])

/** How one item in a batch is answered in place. */
export type AvatarItemControls =
  | { kind: 'open-on-source'; hostId: string }
  | { kind: 'decision' }
  | { kind: 'escalation' }
  | { kind: 'ask'; askId: string | null }
  | { kind: 'loop'; options: readonly ('extend' | 'resume' | 'stop')[] }
  | { kind: 'approve' }
  | { kind: 'dismiss' }
  | { kind: 'text' }

/** The loop's host offers nothing else while a decision waits that only the loop's own view can take. */
function offersOnlyStop({ answerOptions }: InboxItem): boolean {
  return answerOptions?.length === 1 && answerOptions[0].id === 'stop'
}

/**
 * Chooses an item's answer controls from its kind and the host it came from. Remote workstream
 * decisions, workstream escalations and watcher approvals are opened on their source host, whose
 * user-only checks refuse an answer forwarded from here.
 */
export function avatarItemControls(item: InboxItem): AvatarItemControls {
  if (item.hostId !== LOCAL_EXECUTION_HOST_ID && ANSWERED_ON_SOURCE_KINDS.has(item.kind)) {
    return { kind: 'open-on-source', hostId: item.hostId }
  }
  const key = parseHoldKey(item.holdKey)
  switch (item.kind) {
    case 'workstream-decision':
      return key?.kind === 'workstream-decision' || key?.kind === 'plugin-approval'
        ? { kind: 'decision' }
        : { kind: 'escalation' }
    case 'workstream-escalation':
      return { kind: 'escalation' }
    case 'ask':
      return {
        kind: 'ask',
        askId: key?.kind === 'ask' && item.hostId === LOCAL_EXECUTION_HOST_ID ? key.askId : null
      }
    case 'loop-cap':
      return { kind: 'loop', options: offersOnlyStop(item) ? ['stop'] : ['extend', 'stop'] }
    case 'loop-needs-you':
    case 'loop-paused':
      return { kind: 'loop', options: offersOnlyStop(item) ? ['stop'] : ['resume', 'stop'] }
    case 'heimdall-approval':
      return { kind: 'approve' }
    case 'heimdall-escalation':
      return { kind: 'text' }
    case 'approval':
      return { kind: 'approve' }
    case 'failed':
    case 'finished':
    case 'reopened':
    case 'permission':
    case 'chat-prompt':
    case 'agent-finished':
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return { kind: 'dismiss' }
  }
}
