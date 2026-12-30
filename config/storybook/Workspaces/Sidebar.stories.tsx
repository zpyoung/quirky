import { useRef } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import Sidebar from '@/components/Sidebar'
import type { VirtualizedScrollAnchor } from '@/hooks/useVirtualizedScrollAnchor'
import { storyEnvironment } from '../environment'
import { WorkspaceScenarioScope, type WorkspaceScenario } from './sidebar-data'
import { RepositoryLinkPreview, type LinkPreview } from './RepositoryLinkPreview'

function WorkspaceSidebar({ preview }: { preview?: LinkPreview }) {
  const sidebar = useRef<HTMLDivElement>(null)
  const scrollOffset = useRef(0)
  const scrollAnchor = useRef<VirtualizedScrollAnchor>(null)
  return (
    <div
      className="flex max-w-[calc(100vw-2rem)] flex-col gap-2"
      style={{ width: preview === 'narrow' ? 240 : 330 }}
    >
      <div
        ref={sidebar}
        className="flex h-[min(42rem,calc(100vh-2rem))] min-h-96 flex-col rounded-lg border bg-worktree-sidebar can-hover:[&_[data-repo-header-id]:has([data-remote-link])>div:first-child]:pr-18"
      >
        <Sidebar
          docked
          worktreeScrollOffsetRef={scrollOffset}
          worktreeScrollAnchorRef={scrollAnchor}
        />
      </div>
      {preview && <RepositoryLinkPreview sidebar={sidebar} preview={preview} />}
    </div>
  )
}

const meta: Meta<{ scenario: WorkspaceScenario; preview?: LinkPreview }> = {
  title: 'Workspaces/Sidebar',
  parameters: { layout: 'centered' },
  render: ({ scenario, preview }, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <WorkspaceScenarioScope
        key={`${id}:${preview}:${JSON.stringify(environment)}`}
        {...{ scenario, environment, storyId: id }}
      >
        <WorkspaceSidebar preview={preview} />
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

const previewParameters = {
  docs: {
    description: {
      story:
        'Design preview. Click a host icon to see the destination in local preview tabs below the sidebar. No site is contacted.'
    }
  }
}

export const ProjectsWithRemotes: Story = {
  tags: ['prototype'],
  args: { scenario: 'Projects', preview: 'projects' },
  parameters: previewParameters,
  play: async ({ canvas, userEvent }) => {
    const shortcut = await canvas.findByRole('button', {
      name: 'Open github.com/zach/beacon in Quirky'
    })
    await userEvent.click(shortcut)
    await expect(await canvas.findByText('https://github.com/zach/beacon')).toBeVisible()
    await expect(canvas.getByText('Index metrics', { exact: true })).toBeVisible()
    await userEvent.click(shortcut)
    await expect(canvas.getAllByRole('tab', { name: 'GitHub' })).toHaveLength(1)
    await userEvent.click(canvas.getByRole('button', { name: 'Hide browser preview' }))
  }
}

export const RepositoryChooser: Story = {
  tags: ['prototype'],
  args: { scenario: 'Projects', preview: 'chooser' },
  parameters: previewParameters,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const trigger = await canvas.findByRole('button', { name: 'Choose repository remote' })
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(trigger)
    await userEvent.click(await page.findByRole('menuitem', { name: /release.*gitlab.com/ }))
    await expect(await canvas.findByText('https://gitlab.com/team/beacon')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Hide browser preview' }))
  }
}

export const BitbucketAndAzureRepos: Story = {
  tags: ['prototype'],
  args: { scenario: 'Projects', preview: 'providers' },
  parameters: previewParameters
}
export const CodebergAndGenericHost: Story = {
  tags: ['prototype'],
  args: { scenario: 'Projects', preview: 'other' },
  parameters: previewParameters
}
export const NarrowProjectLinks: Story = {
  tags: ['prototype'],
  args: { scenario: 'Projects', preview: 'narrow' },
  parameters: previewParameters,
  globals: { content: 'longNames' }
}
export const LastKnownRepository: Story = {
  tags: ['prototype'],
  args: { scenario: 'Projects', preview: 'offline' },
  parameters: previewParameters,
  globals: { connection: 'offline' }
}
export const RepositoryBrowserUnavailable: Story = {
  tags: ['prototype'],
  args: { scenario: 'Projects', preview: 'error' },
  parameters: previewParameters,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Open github.com/zach/beacon in Quirky' })
    )
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Workspace browser unavailable'
    )
    await expect(canvas.queryByRole('tab', { name: 'GitHub' })).not.toBeInTheDocument()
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
