import { useMemo } from 'react'
import { vi } from 'vitest'
import type { InboxItem } from '../../../../shared/avatar/avatar-types'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../native-chat/chat-turn-env-context'
import type { AvatarFeed } from './blocks/avatar-block-feed'
import { AvatarChatContext } from './blocks/avatar-chat-context'

export const avatarTestEnv: ChatTurnEnv = {
  sessionId: 'avatar-session',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: vi.fn(),
  cancelAsk: vi.fn(),
  markdown: { assets: undefined, onOpenLink: vi.fn() },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  worktreeId: 'wt-home',
  hostServesV1ChatMethods: true
}

export function inboxItem(overrides: Partial<InboxItem>): InboxItem {
  return {
    id: 'itm_1',
    kind: 'loop-cap',
    source: { kind: 'loop', id: 'billing' },
    originalText: 'Billing loop reached 20 iterations.',
    floor: null,
    blocked: false,
    informational: false,
    holdKey: 'loop:loop_billing:cap',
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'batched',
    batchId: 'abat_1',
    settledBy: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

/** Mounts `children` in the avatar's chat with `refresh` as the feed's reload. */
export function InAvatarChat({
  refresh,
  children
}: {
  refresh: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const feed = useMemo<AvatarFeed>(
    () => ({ state: null, rules: null, log: [], refresh }),
    [refresh]
  )
  return (
    <AvatarChatContext.Provider value={feed}>
      <ChatTurnEnvContext.Provider value={avatarTestEnv}>{children}</ChatTurnEnvContext.Provider>
    </AvatarChatContext.Provider>
  )
}
