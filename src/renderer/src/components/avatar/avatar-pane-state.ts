import type { AvatarLogEntry, InboxItem } from '../../../../shared/avatar/avatar-types'
import type { AvatarStateResult } from '../../../../shared/rpc-contract/avatar-params'

/**
 * The pane's state. `empty` is the default state with no turns yet, which the transcript decides;
 * `fallback` is inactive while Claude is the only eligible engine.
 */
export type AvatarPaneState = 'default' | 'needs-you' | 'refreshed' | 'down' | 'fallback'

/** Items waiting on you that the avatar couldn't take: listed on the down pane with answer controls. */
export function avatarDirectItems(items: readonly InboxItem[]): InboxItem[] {
  return items.filter((item) => item.state === 'direct' || item.state === 'delivered-direct')
}

/** The pane's state from the avatar's session, items and log. Down wins, then anything waiting on you. */
export function avatarPaneState(input: {
  state: AvatarStateResult | null
  configuredEngine: string | null
  log: readonly AvatarLogEntry[]
}): AvatarPaneState {
  const { state, configuredEngine, log } = input
  if (state === null || state.session.status === 'down') {
    return 'down'
  }
  if (state.items.some((item) => item.state === 'batched')) {
    return 'needs-you'
  }
  if (
    state.session.engine !== null &&
    configuredEngine !== null &&
    state.session.engine !== configuredEngine
  ) {
    return 'fallback'
  }
  return log.some((entry) => entry.kind === 'refreshed') ? 'refreshed' : 'default'
}
