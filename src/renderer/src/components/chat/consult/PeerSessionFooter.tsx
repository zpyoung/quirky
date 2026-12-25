import { useState } from 'react'
import type { NativeChatComposerNotice } from '@/components/native-chat/native-chat-composer-notice'
import { NativeChatPromptSlotNotices } from '@/components/native-chat/NativeChatComposerNotices'
import { translate } from '@/i18n/i18n'

/**
 * What a peer session's tab shows where a chat's composer goes: the chat's own notices plus one
 * saying the session is a read-only peer, reached through `@@<name>` in the chat it serves, with
 * Start fresh where the host can end it. A retired peer's tab says its session ended instead.
 * A specialist has one task of that chat, so its tab offers no way to ask it more.
 */
export function PeerSessionFooter({
  notices,
  peerName,
  retired,
  delegated = false,
  onStartFresh
}: {
  notices: readonly NativeChatComposerNotice[]
  peerName: string
  retired: boolean
  delegated?: boolean
  onStartFresh: (() => Promise<void>) | undefined
}): React.JSX.Element {
  const [starting, setStarting] = useState(false)
  const endedNotice: NativeChatComposerNotice = {
    key: 'peer-session',
    kind: 'peer',
    text: translate(
      'components.chat.consult.peerSessionEnded',
      "{{peer}}'s session ended. The next consult to {{peer}} starts a fresh session.",
      { peer: peerName }
    )
  }
  const liveNotice: NativeChatComposerNotice = {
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
  const taskNotice: NativeChatComposerNotice = {
    key: 'peer-session',
    kind: 'peer',
    text: retired
      ? translate(
          'components.chat.consult.taskSessionEnded',
          'This specialist’s session ended. What it answered is on its card in the main chat.'
        )
      : translate(
          'components.chat.consult.taskSessionNotice',
          'Read-only: a specialist works here on one task of the main chat. You can stop it on its card there.'
        )
  }
  const peerNotice = retired ? endedNotice : liveNotice
  return (
    <div className="pb-3" data-peer-session-footer>
      <NativeChatPromptSlotNotices notices={[delegated ? taskNotice : peerNotice, ...notices]} />
    </div>
  )
}
