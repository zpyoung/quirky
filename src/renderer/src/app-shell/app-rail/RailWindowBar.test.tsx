// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { QuickLaunchAgentMenuItemsProps } from '@/components/tab-bar/QuickLaunchButton'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import { useAppStore } from '@/store'
import { RailWindowBar } from './RailWindowBar'

vi.mock('@/components/needs-you/NeedsYouTitlebarCount', () => ({
  NeedsYouTitlebarCount: () => null
}))
vi.mock('./WindowWorkspacePickers', () => ({ WindowWorkspacePickers: () => null }))
vi.mock('@/lib/focus-terminal-tab-surface', () => ({ focusTerminalTabSurface: vi.fn() }))
// The rows and their launches have their own tests; these stand for the three ways a row closes.
vi.mock('@/components/tab-bar/QuickLaunchButton', () => ({
  QuickLaunchAgentMenuItems: ({ onDone, onFocusTerminal }: QuickLaunchAgentMenuItemsProps) => (
    <>
      <button type="button" onClick={() => onDone?.()}>
        Pick a chat
      </button>
      <button
        type="button"
        onClick={() => {
          onFocusTerminal('tab-9')
          onDone?.()
        }}
      >
        Pick a terminal
      </button>
      <DropdownMenuItem>New workflow</DropdownMenuItem>
    </>
  )
}))

const returnToWorkspace = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({
    activeWorktreeId: 'folder-1',
    activeGroupIdByWorktree: { 'folder-1': 'group-1' }
  })
})
afterEach(cleanup)

async function openMenu(): Promise<HTMLElement> {
  render(
    <TooltipProvider>
      <RailWindowBar
        pageOpen
        returnToWorkspace={returnToWorkspace}
        needsYouOpen={false}
        toggleNeedsYou={() => {}}
      />
    </TooltipProvider>
  )
  const trigger = screen.getByRole('button', { name: 'New agent' })
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
  await screen.findByRole('menu')
  return trigger
}

/** The menu is gone and has had its turn to give focus back. */
async function closed(): Promise<void> {
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  await new Promise((resolve) => setTimeout(resolve, 10))
}

describe('the rail’s New agent menu', () => {
  it.each(['Pick a chat', 'Pick a terminal', 'New workflow'])(
    'closes on %s and leaves focus to what was launched',
    async (row) => {
      const trigger = await openMenu()

      fireEvent.click(screen.getByText(row))

      await closed()
      expect(trigger).not.toHaveFocus()
      expect(returnToWorkspace).toHaveBeenCalled()
    }
  )

  it('focuses a launched terminal', async () => {
    await openMenu()

    fireEvent.click(screen.getByText('Pick a terminal'))

    await closed()
    expect(focusTerminalTabSurface).toHaveBeenCalledWith('tab-9')
  })

  it('gives focus back to the button when it is dismissed', async () => {
    const trigger = await openMenu()

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

    await closed()
    expect(trigger).toHaveFocus()
    expect(returnToWorkspace).not.toHaveBeenCalled()
  })
})
