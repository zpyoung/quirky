import { describe, expect, it } from 'vitest'
import { CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type { MobileNotificationEvent } from '../../runtime-mobile-notification-controller'
import { projectNotificationChatIdentity } from './notifications-chat-identity'

const chatEvent: MobileNotificationEvent = {
  type: 'notification',
  source: 'agent-task-complete',
  title: 'quirky / feature - Claude finished',
  body: 'Done.',
  chatProviderVariant: { title: 'quirky / feature - Chat · Claude finished', body: 'Done.' },
  worktreeId: 'repo-1::/work/feature',
  agentState: 'done'
}

describe('projectNotificationChatIdentity', () => {
  it('swaps in the Chat wording for a connection that declared the capability', () => {
    expect(
      projectNotificationChatIdentity(chatEvent, {
        clientCapabilities: [CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY]
      })
    ).toEqual({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'quirky / feature - Chat · Claude finished',
      body: 'Done.',
      worktreeId: 'repo-1::/work/feature',
      agentState: 'done'
    })
  })

  it.each([undefined, []])(
    'keeps the engine wording and drops the variant for capabilities %j',
    (clientCapabilities) => {
      const projected = projectNotificationChatIdentity(chatEvent, { clientCapabilities })

      expect(projected).toMatchObject({ title: 'quirky / feature - Claude finished' })
      expect(projected).not.toHaveProperty('chatProviderVariant')
    }
  )

  it('passes events without a variant through untouched', () => {
    const plain: MobileNotificationEvent = {
      type: 'notification',
      source: 'terminal-bell',
      title: 'Bell',
      body: ''
    }
    const dismiss: MobileNotificationEvent = { type: 'dismiss', notificationId: 'n-1' }
    const context = { clientCapabilities: [CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY] }

    expect(projectNotificationChatIdentity(plain, context)).toBe(plain)
    expect(projectNotificationChatIdentity(dismiss, context)).toBe(dismiss)
  })
})
