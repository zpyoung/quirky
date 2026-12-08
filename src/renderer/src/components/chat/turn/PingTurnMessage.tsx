import { AtSign, CornerDownLeft } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { NativeChatPingTurn } from '../../../../../shared/native-chat-ping-turn'

/** "Ping from @x" or "Reply from @x". */
export function pingTurnCaption({ ping }: NativeChatPingTurn): string {
  return ping.replyTo === null
    ? translate('components.chat.turn.pingFrom', 'Ping from @@{{handle}}', { handle: ping.handle })
    : translate('components.chat.turn.replyFrom', 'Reply from @@{{handle}}', {
        handle: ping.handle
      })
}

/**
 * A turn another chat's ping started: on the left and named for its sender, so it never reads as
 * something the user typed here.
 */
export function PingTurnMessage({ ping }: { ping: NativeChatPingTurn }): React.JSX.Element {
  const Icon = ping.ping.replyTo === null ? AtSign : CornerDownLeft
  return (
    <div
      className="flex flex-col items-start gap-1"
      data-chat-row="ping"
      data-ping-origin={ping.ping.origin}
    >
      <div className="flex items-center gap-1 text-2xs text-chat-foreground-faint">
        <Icon className="size-3 shrink-0" aria-hidden="true" />
        <span>{pingTurnCaption(ping)}</span>
      </div>
      <div className="max-w-[80%] rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere]">
        <p className="whitespace-pre-wrap">{ping.text}</p>
      </div>
    </div>
  )
}
