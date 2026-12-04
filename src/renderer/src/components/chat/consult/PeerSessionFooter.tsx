import { useState } from 'react'
import type { NativeChatComposerNotice } from '@/components/native-chat/native-chat-composer-notice'
import { NativeChatPromptSlotNotices } from '@/components/native-chat/NativeChatComposerNotices'
import { translate } from '@/i18n/i18n'

/**
 * What a peer session's tab shows where a chat's composer goes: the chat's own notices plus one
 * saying the session is a read-only peer, reached through `@@<name>` in the chat it serves, with
 * Start fresh where the host can end it.
 */
export function PeerSessionFooter({
  notices,
  peerName,
  onStartFresh
}: {
  notices: readonly NativeChatComposerNotice[]
  peerName: string
  onStartFresh: (() => Promise<boolean>) | undefined
}): React.JSX.Element {
  const [starting, setStarting] = useState(false)
  const peerNotice: NativeChatComposerNotice = {
    key: 'peer-session',
    kind: 'peer',
    text: translate(
      'components.chat.consult.peerSessionNotice',
      'Read-only peer session. To ask {{peer}} something, use @@{{peer}} in the main chat. Closing this tab hides it and keeps the session.',
      { peer: peerName }
    ),
    ...(onStartFresh
      ? {
          action: {
            label: translate('components.chat.consult.startFresh', 'Start fresh'),
            disabled: starting,
            onClick: () => {
              setStarting(true)
              void onStartFresh().finally(() => setStarting(false))
            }
          }
        }
      : {})
  }
  return (
    <div className="pb-3" data-peer-session-footer>
      <NativeChatPromptSlotNotices notices={[peerNotice, ...notices]} />
    </div>
  )
}
