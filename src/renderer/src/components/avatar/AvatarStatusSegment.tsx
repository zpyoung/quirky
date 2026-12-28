import { Bot } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AvatarStateResult } from '../../../../shared/rpc-contract/avatar-params'
import { avatarDirectItems } from './avatar-pane-state'
import { openAvatarTab } from './open-avatar-tab'
import { useAvatarState } from './use-avatar-state'
import { useAvatarWorkspaceEnabled } from './avatar-workspace'

export type AvatarIndicator = {
  tone: 'idle' | 'needs-you' | 'down' | 'off'
  /** Items waiting on you: batched while it runs, reaching you directly while it is down. */
  count: number
  label: string
  ariaLabel: string
}

/** What the status-bar segment and the floating button show for the avatar's state. */
export function avatarIndicator(state: AvatarStateResult | null): AvatarIndicator {
  if (state === null) {
    return {
      tone: 'idle',
      count: 0,
      label: translate('components.avatar.header.name', 'Avatar'),
      ariaLabel: translate('components.avatar.status.idleAria', 'Open the avatar')
    }
  }
  const { session } = state
  if (session.status === 'down') {
    const count = avatarDirectItems(state.items).length
    if (session.downReason === 'disabled') {
      return {
        tone: 'off',
        count,
        label: translate('components.avatar.status.off', 'Avatar off'),
        ariaLabel: translate(
          'components.avatar.status.offAria',
          'The avatar is off. Click to open it.'
        )
      }
    }
    return {
      tone: 'down',
      count,
      label: translate('components.avatar.status.stopped', 'Avatar stopped'),
      ariaLabel: translate(
        'components.avatar.status.stoppedAria',
        "The avatar isn't running; {{count}} reaching you directly. Click to open it.",
        { count }
      )
    }
  }
  if (state.needsYou > 0) {
    return {
      tone: 'needs-you',
      count: state.needsYou,
      label: translate('components.avatar.status.needsYou', '{{count}} need you', {
        count: state.needsYou
      }),
      ariaLabel: translate(
        'components.avatar.status.needsYouAria',
        '{{count}} need you. Click to open the avatar.',
        { count: state.needsYou }
      )
    }
  }
  return {
    tone: 'idle',
    count: 0,
    label: translate('components.avatar.header.name', 'Avatar'),
    ariaLabel: translate('components.avatar.status.idleAria', 'Open the avatar')
  }
}

export const AVATAR_TONE_ICON_CLASS: Record<AvatarIndicator['tone'], string> = {
  idle: 'text-muted-foreground',
  off: 'text-muted-foreground',
  'needs-you': 'text-agent-question',
  down: 'text-agent-failed'
}

const AVATAR_TONE_TEXT_CLASS: Record<AvatarIndicator['tone'], string> = {
  ...AVATAR_TONE_ICON_CLASS,
  'needs-you': 'text-agent-question-text'
}

/** The avatar in the status bar: amber with a count when something needs you, red when it is down. */
export function AvatarStatusSegment({ iconOnly }: { iconOnly: boolean }): React.JSX.Element | null {
  const enabled = useAvatarWorkspaceEnabled()
  const { state } = useAvatarState()
  if (!enabled) {
    return null
  }
  const indicator = avatarIndicator(state)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="avatar-status-segment"
          data-avatar-tone={indicator.tone}
          data-floating-terminal-toggle
          onClick={openAvatarTab}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/70"
          aria-label={indicator.ariaLabel}
        >
          <Bot className={cn('size-3', AVATAR_TONE_ICON_CLASS[indicator.tone])} aria-hidden />
          {iconOnly ? null : <span className="text-2xs">{indicator.label}</span>}
          {indicator.count > 0 && (iconOnly || indicator.tone !== 'needs-you') ? (
            <span
              data-testid="avatar-status-count"
              className={cn('text-2xs font-semibold', AVATAR_TONE_TEXT_CLASS[indicator.tone])}
            >
              {indicator.count}
            </span>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {indicator.ariaLabel}
      </TooltipContent>
    </Tooltip>
  )
}
