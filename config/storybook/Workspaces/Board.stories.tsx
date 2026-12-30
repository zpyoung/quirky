import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import WorkspaceKanbanDrawer from '@/components/sidebar/WorkspaceKanbanDrawer'
import SidebarToolbar from '@/components/sidebar/SidebarToolbar'
import { storyEnvironment } from '../environment'
import { WorkspaceScenarioScope, type WorkspaceScenario } from './sidebar-data'

function WorkspaceBoard() {
  const [open, setOpen] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <>
      <div className="flex h-screen w-[330px] flex-col border-r bg-worktree-sidebar">
        <SidebarToolbar
          hideAccount
          workspaceBoardOpen={open}
          onWorkspaceBoardToggle={() => setOpen(!open)}
        />
      </div>
      <WorkspaceKanbanDrawer
        open={open}
        dragPreview={false}
        preserveOpenForMenu={menuOpen}
        statusBarVisible={false}
        onOpenChange={setOpen}
        onMenuOpenChange={setMenuOpen}
      />
    </>
  )
}

const meta: Meta<{ scenario: WorkspaceScenario }> = {
  title: 'Workspaces/Board',
  parameters: { layout: 'fullscreen' },
  render: ({ scenario }, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <WorkspaceScenarioScope
        key={`${id}:${JSON.stringify(environment)}`}
        {...{ scenario, environment, storyId: id }}
      >
        <WorkspaceBoard />
      </WorkspaceScenarioScope>
    )
  }
}

export default meta
type Story = StoryObj<typeof meta>

export const StatusLanes: Story = {
  args: { scenario: 'Board' },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const board = within(await page.findByRole('dialog', { name: 'Workspace board' }))
    await expect(board.getByText('Review', { exact: true })).toBeVisible()
    await expect(await board.findByText('Keyboard shortcuts')).toBeVisible()
    await expect(await board.findByText('Index metrics')).toBeVisible()
    const search = board.getByRole('textbox', { name: 'Search workspaces' })
    await userEvent.type(search, 'metrics')
    await expect(board.queryByText('Keyboard shortcuts')).not.toBeInTheDocument()
    await expect(board.getByText('Index metrics')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(search).toHaveValue('')
    await expect(await board.findByText('Keyboard shortcuts')).toBeVisible()
  }
}

export const Empty: Story = {
  args: { scenario: 'Empty' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    const board = within(await page.findByRole('dialog', { name: 'Workspace board' }))
    await expect(board.getByText('Review', { exact: true })).toBeVisible()
    await expect(board.getAllByText('Empty')[0]).toBeVisible()
  }
}

export const Filtered: Story = {
  args: { scenario: 'Filtered' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    const board = within(await page.findByRole('dialog', { name: 'Workspace board' }))
    await expect(board.getByRole('button', { name: 'Remove tag filter Release' })).toBeVisible()
    await expect(await board.findByText('Keyboard shortcuts')).toBeVisible()
    await expect(board.queryByText('Index metrics')).not.toBeInTheDocument()
  }
}
