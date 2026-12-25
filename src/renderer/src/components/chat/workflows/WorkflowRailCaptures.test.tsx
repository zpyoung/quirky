// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ChatCapture } from '../turn/use-chat-capture'
import { WorkflowRailCaptures } from './WorkflowRailCaptures'

const { offerCapture } = vi.hoisted(() => ({ offerCapture: vi.fn() }))
vi.mock('@/lib/plugin-capture-offer', () => ({ offerCapture }))
afterEach(cleanup)

it('saves the decision the user picks, and lists no card that decided nothing', () => {
  const reviewer = {
    pluginKey: 'lab.library',
    tabKey: 'plugin:lab.library/main',
    title: 'Save to Library',
    projectScopes: ['folder:notes'],
    recordsFrom: []
  }
  const capture: ChatCapture = {
    reviewers: [reviewer],
    offerOf: (part, text, title) => ({
      title: title ?? '',
      source: { kind: 'chat', sessionId: 'chat-1', part },
      text
    })
  }
  render(
    <TooltipProvider>
      <WorkflowRailCaptures
        instanceId="flow-1"
        capture={capture}
        rail={[
          { id: 'research', title: 'Offline mode' },
          { id: 'decision.scope', title: 'Scope · open', body: 'Limit reads' },
          { id: 'decision.store', title: 'Store · agreed', body: 'Use SQLite' }
        ]}
      />
    </TooltipProvider>
  )
  fireEvent.keyDown(screen.getByRole('button', { name: 'Save to Library' }), { key: 'Enter' })
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Scope · open',
    'Store · agreed'
  ])

  fireEvent.click(screen.getByRole('menuitem', { name: 'Store · agreed' }))
  expect(offerCapture.mock.calls).toEqual([
    [
      reviewer,
      {
        title: 'Store · agreed',
        source: {
          kind: 'chat',
          sessionId: 'chat-1',
          part: { kind: 'card', id: 'flow-1:decision.store' }
        },
        text: 'Store · agreed\nUse SQLite'
      }
    ]
  ])
})
