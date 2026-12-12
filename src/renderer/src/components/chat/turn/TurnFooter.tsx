import { useEffect, useState } from 'react'
import {
  describeNativeChatTurnFooter,
  type NativeChatTurnEnding,
  type NativeChatTurnFooterKey
} from '../../../../../shared/native-chat-turn-layout'
import { NATIVE_CHAT_TURN_STATUS_COPY } from '../../../../../shared/native-chat-turn-status'
import { useNow } from '@/hooks/use-now'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useChatTurnEnv } from './chat-turn-env'
import { InterruptedRow } from './InterruptedRow'
import { chatFooterClockStart } from './turn-footer-clock'

const COPIED_RESET_MS = 1500

const FOOTER_ACTION_CLASS =
  'rounded-sm text-chat-foreground-faint hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

const TONE_CLASS = {
  muted: 'text-chat-foreground-faint',
  live: 'text-chat-warning',
  failure: 'text-destructive'
} as const

function footerText(key: NativeChatTurnFooterKey, duration: string | null): string {
  return translate(
    `components.native-chat.status.${key}`,
    NATIVE_CHAT_TURN_STATUS_COPY[key],
    duration === null ? {} : { value0: duration }
  )
}

/**
 * Closes every turn with how it ended: the running clock with Stop, or the settled duration, and
 * Copy for the answer when the turn has one. An interrupted turn keeps its existing notice here.
 */
export function TurnFooter({
  ending,
  turnId,
  recordedStartedAt,
  durationMs,
  copyText
}: {
  ending: NativeChatTurnEnding
  turnId: string | null
  /** The host's stamp for the turn's start, which only a local chat may compare with this clock. */
  recordedStartedAt: number
  durationMs: number | undefined
  /** The answer's markdown; null when this ending offers no Copy. */
  copyText: string | null
}): React.JSX.Element {
  const { stopTurn, target, liveRun } = useChatTurnEnv()
  const live = ending === 'running' || ending === 'waiting'
  const now = useNow(1000, live)
  const [firstSeenAt] = useState(() => Date.now())
  const startedAt =
    chatFooterClockStart({ turnId, recordedStartedAt, target, liveRun }) ?? firstSeenAt
  const seconds = live
    ? Math.max(0, (now - startedAt) / 1000)
    : durationMs === undefined
      ? null
      : durationMs / 1000
  const { key, duration, tone } = describeNativeChatTurnFooter({ ending, seconds })
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) {
      return undefined
    }
    const timer = setTimeout(() => setCopied(false), COPIED_RESET_MS)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = (): void => {
    if (copyText === null) {
      return
    }
    window.api.ui.writeClipboardText(copyText).then(
      () => setCopied(true),
      () => setCopied(false)
    )
  }

  return (
    <div
      data-chat-row="turn-footer"
      className="mt-1 flex min-w-0 items-center gap-3 border-t border-border pt-1 text-xs"
    >
      {ending === 'interrupted' ? (
        <InterruptedRow {...(durationMs === undefined ? {} : { durationMs })} />
      ) : (
        <span className={cn(TONE_CLASS[tone])} aria-live={live ? 'off' : undefined}>
          {footerText(key, duration)}
        </span>
      )}
      {ending === 'running' && stopTurn !== undefined && (
        <button type="button" className={FOOTER_ACTION_CLASS} onClick={stopTurn}>
          {translate('components.native-chat.status.stop', NATIVE_CHAT_TURN_STATUS_COPY.stop)}
        </button>
      )}
      {copyText !== null && (
        <button type="button" className={FOOTER_ACTION_CLASS} onClick={copy}>
          {copied
            ? translate(
                'components.native-chat.status.copiedAnswer',
                NATIVE_CHAT_TURN_STATUS_COPY.copiedAnswer
              )
            : translate(
                'components.native-chat.status.copyAnswer',
                NATIVE_CHAT_TURN_STATUS_COPY.copyAnswer
              )}
        </button>
      )}
    </div>
  )
}
