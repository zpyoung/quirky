// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DashboardCard } from '../../../../shared/dashboard-snapshot'
import { TooltipProvider } from '@/components/ui/tooltip'
import { i18n } from '@/i18n/i18n'
import { AgentKanbanLaneCards } from './AgentKanbanLaneCards'

const cards: DashboardCard[] = Array.from({ length: 40 }, (_, index) => ({
  paneKey: `pane-${index}`,
  ptyId: `pty-${index}`,
  agentType: 'claude',
  bucket: 'working',
  dotState: 'working',
  task: 'task',
  repoId: 'repo',
  worktreeId: `worktree-${index}`,
  tabId: `tab-${index}`,
  leafId: 'leaf',
  repoName: 'Quirky',
  worktreeName: `Workspace ${index + 1}`,
  startedAt: 0,
  finishedAt: null,
  stateChangedAt: 0,
  unseen: false,
  subagents: index === 1 ? [{ id: 'subagent', name: 'Helper', dotState: 'working' }] : undefined
}))

function Lane({ rows = cards }: { rows?: DashboardCard[] }) {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  return (
    <TooltipProvider>
      <div ref={setScrollElement} data-testid="scroller">
        <AgentKanbanLaneCards
          cards={rows}
          scrollElement={scrollElement}
          repoIcons={undefined}
          now={0}
          dialogPaneKey={undefined}
          onOpenTerminal={vi.fn()}
        />
      </div>
    </TooltipProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.dataset.testid === 'scroller' ? 300 : this.hasAttribute('data-index') ? 104 : 0
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('bridges Tab across a gap instead of jumping to the last mounted card', () => {
  render(<Lane />)
  expect(screen.queryByRole('button', { name: 'Workspace 20' })).toBeNull()
  const mounted = screen.getAllByRole('listitem')
  const beforeGap = mounted.at(-2)!
  const neighbourPosition = Number(beforeGap.getAttribute('aria-posinset')) + 1
  const lastControl = within(beforeGap).getAllByRole('button').at(-1)!
  act(() => lastControl.focus())
  fireEvent.keyDown(lastControl, { key: 'Tab' })
  expect(document.activeElement).toHaveTextContent(`Workspace ${neighbourPosition}`)
})

it('retains disclosure while scrolling and resets it after leaving the lane', () => {
  const { rerender } = render(<Lane />)
  fireEvent.click(screen.getByRole('button', { name: '1 subagent' }))
  expect(screen.getByText('Helper')).toBeInTheDocument()
  const scroller = screen.getByTestId('scroller')
  fireEvent.scroll(scroller, { target: { scrollTop: 2_000 } })
  expect(screen.queryByText('Helper')).toBeNull()
  fireEvent.scroll(scroller, { target: { scrollTop: 0 } })
  expect(screen.getByText('Helper')).toBeInTheDocument()
  rerender(<Lane rows={cards.filter((card) => card.paneKey !== 'pane-1')} />)
  rerender(<Lane />)
  expect(screen.getByRole('button', { name: '1 subagent' })).toHaveAttribute(
    'aria-expanded',
    'false'
  )
})
