// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { storedVisual } from '../../../../../shared/view-spec/view-interaction.test-fixture'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../../shared/view-spec/view-spec-catalog-interaction'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../../native-chat/chat-turn-env-context'
import { clearViewReplyProgressForTests } from '../../../../../shared/view-spec/view-reply-progress'
import { VisualPanel } from './VisualPanel'

vi.mock('../markdown', () => ({ ChatMarkdown: () => null }))
vi.mock('./panel-link-opening', () => ({ openPanelLink: vi.fn(), openPanelPreview: vi.fn() }))

afterEach(() => {
  cleanup()
  clearViewReplyProgressForTests()
})

const answer = vi.fn()

const env: ChatTurnEnv = {
  sessionId: 's1',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: vi.fn(),
  cancelAsk: vi.fn(),
  markdown: { assets: undefined, onOpenLink: vi.fn() },
  onOpenPlan: undefined,
  onOpenVisual: vi.fn(),
  onSendComments: undefined,
  hostServesV1ChatMethods: true,
  viewReplies: { support: 'supported', answer, delivery: () => undefined }
}

const decision = (version: number): AgentJournalRenderItem => ({
  itemId: 'item-1',
  revision: version,
  sequence: 1,
  observedAt: 1,
  body: { ...storedVisual(INTERACTIVE_VIEW_EXAMPLES.action), version }
})

const panel = (version: number) => (
  <ChatTurnEnvContext.Provider value={env}>
    <VisualPanel
      items={[decision(version)]}
      sessionId="s1"
      target={env.target}
      workspaceRoot={null}
      onClose={vi.fn()}
    />
  </ChatTurnEnvContext.Provider>
)

it('keeps the focused control in place through a revision, and takes no press until it is seen', async () => {
  const user = userEvent.setup()
  const drawn = render(panel(1))
  const keep = screen.getByRole('button', { name: 'Keep it' })
  keep.focus()

  drawn.rerender(panel(2))
  await user.keyboard('{Enter}')

  expect(keep).toHaveFocus()
  expect(answer).not.toHaveBeenCalled()
  expect(screen.getByRole('status')).toHaveTextContent('This card changed since you started.')
})

it('lists a view under its own title when it was opened without one', () => {
  render(panel(1))
  expect(
    screen.getByRole('button', { name: INTERACTIVE_VIEW_EXAMPLES.action.title })
  ).toBeInTheDocument()
})
