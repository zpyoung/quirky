import { memo } from 'react'
import {
  formatNativeChatStamp,
  type NativeChatTimeStamp
} from '../../../../../shared/native-chat-transcript-stamps'
import { translate } from '@/i18n/i18n'

/** The centered time the transcript shows after a pause or at a new day. */
export const ChatTimeStamp = memo(function ChatTimeStamp({
  at,
  showDate
}: NativeChatTimeStamp): React.JSX.Element {
  return (
    <div data-chat-row="stamp" className="flex justify-center pt-3 pb-1">
      <time
        dateTime={new Date(at).toISOString()}
        className="text-xs text-chat-foreground-faint tabular-nums"
      >
        {formatNativeChatStamp({ at, showDate }, { translate })}
      </time>
    </div>
  )
})
