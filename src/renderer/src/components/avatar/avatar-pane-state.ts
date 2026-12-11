import { translate } from '@/i18n/i18n'
import type { AvatarLogEntry, InboxItem } from '../../../../shared/avatar/avatar-types'
import type {
  AvatarStateResult,
  AvatarThreadResult
} from '../../../../shared/rpc-contract/avatar-params'

type AvatarPaneState =
  | 'unverified'
  | 'starting'
  | 'updating'
  | 'down'
  | 'default'
  | 'needs-you'
  | 'refreshed'
  | 'fallback'

/** Items waiting on you that the avatar couldn't take: listed on the down pane with answer controls. */
export function avatarDirectItems(items: readonly InboxItem[]): InboxItem[] {
  return items.filter((item) => item.state === 'direct' || item.state === 'delivered-direct')
}

export function avatarPaneState(input: {
  state: AvatarStateResult | null
  thread: AvatarThreadResult | null
  configuredEngine: string | null
  log: readonly AvatarLogEntry[]
}): AvatarPaneState {
  const { state, thread, configuredEngine, log } = input
  if (state === null) {
    return 'unverified'
  }
  if (state.session.status === 'down') {
    return 'down'
  }
  if (thread === null) {
    switch (state.session.status) {
      case 'starting':
        return 'starting'
      case 'refreshing':
        return 'updating'
      case 'running':
        return 'unverified'
    }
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

export function avatarPaneNotice(state: AvatarPaneState) {
  switch (state) {
    case 'down':
      return {
        kind: 'down',
        subtitle: translate('components.avatar.header.stopped', 'stopped'),
        placeholder: translate('components.avatar.composer.disabled', "The avatar isn't running")
      } as const
    case 'starting': {
      const subtitle = translate('components.avatar.header.starting', 'Starting…')
      return {
        kind: 'status',
        subtitle,
        placeholder: subtitle,
        body: translate('components.avatar.pane.starting', 'The avatar is starting…')
      } as const
    }
    case 'updating': {
      const subtitle = translate('components.avatar.header.updating', 'Updating…')
      return {
        kind: 'status',
        subtitle,
        placeholder: subtitle,
        body: translate('components.avatar.pane.updating', 'The avatar is updating…')
      } as const
    }
    case 'unverified': {
      const subtitle = translate('components.avatar.header.unverified', 'Status not verified')
      return {
        kind: 'status',
        subtitle,
        placeholder: subtitle,
        body: translate('components.avatar.pane.unverified', 'Waiting to verify the avatar chat.')
      } as const
    }
    default:
      return null
  }
}
