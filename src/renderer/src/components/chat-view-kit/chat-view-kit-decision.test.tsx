// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import {
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
} from '../../../../shared/agent-session-view-reply-capabilities'
import { AgentSessionViewReplyParams } from '../../../../shared/rpc-contract/agent-session-view-reply-params'
import { storedVisual } from '../../../../shared/view-spec/view-interaction.test-fixture'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../shared/view-spec/view-spec-catalog-interaction'
import { clearViewReplyProgressForTests } from '../../../../shared/view-spec/view-reply-progress'
import { ChatSession } from '../chat/session/ChatSession'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/structured-agent-session-read-owner'
import {
  FAKE_HOST_CAPABILITIES,
  fakeHost,
  journalRow,
  replyRow,
  userRow
} from '../native-chat/use-structured-agent-session-fake-host.test-support'
import { ChatTimeline } from './chat-view-kit'
import { ChatViewKitProvider } from './ChatViewKitProvider'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})
vi.mock('../chat/composer/Composer', () => ({
  Composer: () => <div data-composer-mode="chat" />
}))

const CHAT = {
  tabId: 'tab-1',
  sessionId: 'decision-1',
  target: { kind: 'local' },
  agent: 'codex',
  isVisible: true,
  isFocusedGroup: true
} as const

afterEach(() => {
  cleanup()
  clearViewReplyProgressForTests()
  resetStructuredAgentSessionReadOwnersForTests()
})

const draw = (chat: ReactNode) =>
  render(
    <TooltipProvider>
      <ConfirmationDialogProvider>{chat}</ConfirmationDialogProvider>
    </TooltipProvider>
  )

it('sends one answer for a card pressed in a plugin view and again in the built-in panel', async () => {
  const user = userEvent.setup()
  const title = INTERACTIVE_VIEW_EXAMPLES.form.title
  fakeHost.start({
    items: [
      userRow('u1', 1, 'what should we ship?'),
      replyRow('a1', 2, 'pick the settings'),
      journalRow('v1', 3, {
        ...storedVisual(INTERACTIVE_VIEW_EXAMPLES.form),
        title,
        placement: 'pane'
      })
    ],
    capabilities: [
      ...FAKE_HOST_CAPABILITIES,
      AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
      AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
    ],
    answer: (method) => (method === 'agentSession.view.reply' ? new Promise(() => {}) : undefined)
  })
  const plugin = draw(<ChatViewKitProvider View={() => <ChatTimeline />} {...CHAT} />)
  const card = await screen.findByRole('article', { name: title })
  await user.click(within(card).getByRole('radio', { name: 'Beta' }))
  await user.click(within(card).getByRole('button', { name: 'Use these settings' }))

  expect(await within(card).findByText('Sending your answer…')).toBeInTheDocument()
  plugin.unmount()
  draw(<ChatSession {...CHAT} />)
  await user.click(await screen.findByRole('button', { name: /^Release settings v3/ }))
  const panel = within(await screen.findByRole('region', { name: 'Visuals' }))
  expect(panel.getByRole('radio', { name: 'Beta' })).toBeChecked()
  expect(panel.getByText('Sending your answer…')).toBeInTheDocument()
  await user.click(panel.getByRole('button', { name: 'Use these settings' }))

  const sent = fakeHost.calls('agentSession.view.reply')
  expect(sent).toHaveLength(1)
  expect(AgentSessionViewReplyParams.parse(sent[0])).toMatchObject({
    envelope: { sessionId: 'decision-1', expectedRuntimeFence: 3 },
    viewId: 'view-1',
    expectedVersion: 3,
    actionId: 'submit',
    values: { channel: 'beta', 'bake-days': 2 }
  })
})
