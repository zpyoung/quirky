import { useRef } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import Sidebar from '@/components/Sidebar'
import type { VirtualizedScrollAnchor } from '@/hooks/useVirtualizedScrollAnchor'
import { storyEnvironment } from '../environment'
import { WorkspaceScenarioScope, type WorkspaceScenario } from './sidebar-data'

function WorkspaceSidebar() {
  const scrollOffset = useRef(0)
  const scrollAnchor = useRef<VirtualizedScrollAnchor>(null)
  return (
    <div className="flex h-[min(42rem,calc(100vh-2rem))] w-[330px] flex-col rounded-lg border bg-worktree-sidebar">
      <Sidebar
        docked
        worktreeScrollOffsetRef={scrollOffset}
        worktreeScrollAnchorRef={scrollAnchor}
      />
    </div>
  )
}

const meta: Meta<{ scenario: WorkspaceScenario }> = {
  title: 'Workspaces/Sidebar',
  parameters: { layout: 'centered' },
  render: ({ scenario }, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <WorkspaceScenarioScope
        key={`${id}:${JSON.stringify(environment)}`}
        {...{ scenario, environment, storyId: id }}
      >
        <WorkspaceSidebar />
      </WorkspaceScenarioScope>
    )
  }
}

export default meta
type Story = StoryObj<typeof meta>

export const Projects: Story = {
  args: { scenario: 'Projects' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(canvas.getByText('Projects', { exact: true })).toBeVisible()
    await expect(await canvas.findByText('Platform', { exact: true })).toBeVisible()
    await expect(await canvas.findByText('Keyboard shortcuts')).toBeVisible()
    const board = canvas.getByRole('button', { name: 'Workspace board' })
    await expect(board).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(board)
    await expect(board).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(page.getByRole('dialog', { name: 'Workspace board' })).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await expect(board).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { name: 'Workspace board' })).not.toBeInTheDocument()
    )
  }
}

export const StatusGroups: Story = {
  args: { scenario: 'StatusGroups' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Workspaces', { exact: true })).toBeVisible()
    await expect(await canvas.findByText('Review', { exact: true })).toBeVisible()
    await expect(await canvas.findByText('In progress', { exact: true })).toBeVisible()
  }
}

export const RemoteProject: Story = {
  args: { scenario: 'Remote' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Keyboard shortcuts')).toBeVisible()
    await expect(
      await canvas.findByRole('button', { name: 'Connect to SSH host Build server' })
    ).toBeVisible()
  }
}

export const HiddenProjects: Story = {
  args: { scenario: 'Hidden' },
  play: async ({ canvas, userEvent }) => {
    const disclosure = canvas.getByRole('button', { name: 'Hidden projects (1)' })
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(disclosure)
    await expect(canvas.getByText(/Observatory/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Show project' })).toBeVisible()
  }
}

export const SavedView: Story = {
  args: { scenario: 'Saved' },
  play: async ({ canvas, userEvent }) => {
    const saved = canvas.getByRole('tab', { name: 'Release desk' })
    await expect(saved).toHaveAttribute('aria-selected', 'true')
    await expect(await canvas.findByText('Keyboard shortcuts')).toBeVisible()
    await expect(canvas.queryByText('Index metrics')).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('tab', { name: 'All' }))
    await expect(await canvas.findByText('Index metrics')).toBeVisible()
    await userEvent.click(saved)
    await expect(saved).toHaveAttribute('aria-selected', 'true')
    await expect(canvas.queryByText('Index metrics')).not.toBeInTheDocument()
  }
}

export const TagFilter: Story = {
  args: { scenario: 'Filtered' },
  play: async ({ canvas, userEvent }) => {
    const remove = canvas.getByRole('button', { name: 'Remove tag filter Release' })
    await expect(remove).toBeVisible()
    await expect(canvas.queryByText('Index metrics')).not.toBeInTheDocument()
    await userEvent.click(remove)
    await expect(await canvas.findByText('Index metrics')).toBeVisible()
    await expect(remove).not.toBeInTheDocument()
  }
}

export const WorkspaceLineage: Story = {
  args: { scenario: 'Lineage' },
  play: async ({ canvas, userEvent }) => {
    const hideChild = { name: 'Hide 1 child workspace' }
    const showChild = { name: 'Show 1 child workspace' }
    const disclosure = await canvas.findByRole('button', {
      name: /^(?:Show|Hide) 1 child workspace$/
    })
    if (disclosure.getAttribute('aria-expanded') === 'false') {
      await userEvent.click(disclosure)
    }
    await expect(await canvas.findByText('Shortcut documentation')).toBeVisible()

    // Expanded lineage uses a different virtual row, so toggling replaces the button.
    await userEvent.click(await canvas.findByRole('button', hideChild))
    const collapsedDisclosure = await canvas.findByRole('button', showChild)
    await expect(collapsedDisclosure).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() =>
      expect(canvas.queryByText('Shortcut documentation')).not.toBeInTheDocument()
    )

    await userEvent.click(collapsedDisclosure)
    await expect(await canvas.findByRole('button', hideChild)).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    await expect(await canvas.findByText('Shortcut documentation')).toBeVisible()
  }
}

export const Empty: Story = {
  args: { scenario: 'Empty' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('No workspaces found')).toBeVisible()
  }
}

export const Discovering: Story = {
  args: { scenario: 'Discovering' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Discovering workspaces…')).toBeVisible()
  }
}

export const StaleFolder: Story = {
  args: { scenario: 'Stale' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Research notes')).toBeVisible()
    await expect(await canvas.findByLabelText('Folder not found')).toBeVisible()
  }
}
