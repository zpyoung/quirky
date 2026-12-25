import { act } from 'react-test-renderer'
import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { AVATAR_HOST_NOTE_PRESENTATION } from '../avatar/avatar-refresh-transcript'
import { emitAppLeavingForeground } from '../device-store/app-foreground'
import { publishDeviceRows } from '../device-store/device-rows'
import { mountHookAsync } from '../test-support/mounted-react'
import { chatMessage, proseMessage } from './mobile-native-chat-message-row.test-fixture'
import { useMobileChatTranscriptSnapshot } from './use-mobile-chat-transcript-snapshot'
import type { MobileNativeChatSession } from './use-mobile-native-chat-session'

const mountWith = (session: Partial<MobileNativeChatSession>, connected: boolean) =>
  mountHookAsync(useMobileChatTranscriptSnapshot, {
    hostId: 'host-a',
    worktreeId: 'workspace-a',
    sessionId: 'avatar-session',
    enabled: true,
    connected,
    settled: false,
    session: {
      messages: [],
      status: 'ready',
      transcriptLoading: false,
      hasMore: false,
      loadingEarlier: false,
      loadEarlier: () => {},
      ...session
    }
  })

it("reopens offline with Quirky's note still marked as its own, not as words you sent", async () => {
  const saved = new Map<string, string | null>()
  publishDeviceRows({
    read: async (_hostId, _table, key) => ({ status: 'ok', values: [saved.get(key) ?? null] }),
    write: async (_hostId, _table, key, value) => {
      saved.set(key, value)
      return { written: true }
    }
  })
  const messages: NativeChatMessage[] = [
    chatMessage(
      'user',
      [
        {
          type: 'text',
          text: 'You answered: Update now',
          presentation: AVATAR_HOST_NOTE_PRESENTATION
        }
      ],
      { id: 'note' }
    ),
    proseMessage('user', 'What changed?', { id: 'mine' })
  ]
  const live = await mountWith({ messages }, true)
  await act(async () => emitAppLeavingForeground())
  live.unmount()

  const reopened = await mountWith({ status: 'loading', transcriptLoading: true }, false)
  expect(reopened.current.session.messages).toEqual(messages)
})
