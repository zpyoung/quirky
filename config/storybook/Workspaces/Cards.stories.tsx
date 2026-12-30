import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import WorktreeCard from '@/components/sidebar/WorktreeCard'
import { useAllWorktrees } from '@/store/selectors'
import { useAppStore } from '@/store'
import { storyEnvironment } from '../environment'
import { WorkspaceScenarioScope, type WorkspaceScenario } from './sidebar-data'

function WorkspaceCard() {
  const [worktree] = useAllWorktrees()
  const repos = useAppStore((state) => state.repos)
  if (!worktree) {
    return null
  }
  return (
    <div className="w-[330px] rounded-lg border bg-worktree-sidebar p-2">
      <WorktreeCard
        worktree={worktree}
        repo={repos.find(({ id }) => id === worktree.repoId)}
        isActive={false}
        inPinnedSection={worktree.isPinned}
        nativeDragEnabled={false}
      />
    </div>
  )
}

const meta: Meta<{ scenario: WorkspaceScenario }> = {
  title: 'Workspaces/Cards',
  parameters: { layout: 'centered' },
  render: ({ scenario }, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <WorkspaceScenarioScope
        key={`${id}:${JSON.stringify(environment)}`}
        {...{ scenario, environment, storyId: id }}
      >
        <WorkspaceCard />
      </WorkspaceScenarioScope>
    )
  }
}

export default meta
type Story = StoryObj<typeof meta>

export const Tagged: Story = {
  args: { scenario: 'Card' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Keyboard shortcuts')).toBeVisible()
    // The chip row also renders an aria-hidden copy to measure overflow.
    await waitFor(() =>
      expect(canvas.getByText('Release', { ignore: '[aria-hidden="true"] *' })).toBeVisible()
    )
  }
}

export const NestedAgents: Story = {
  args: { scenario: 'Agents' },
  play: async ({ canvas, userEvent }) => {
    const disclosure = await canvas.findByRole('button', { name: /Show 1 child agent/ })
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(disclosure)
    await expect(await canvas.findByRole('button', { name: /Hide 1 child agent/ })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
  }
}

export const Pinned: Story = {
  args: { scenario: 'Pinned' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const card = canvas.getByText('Keyboard shortcuts')
    await userEvent.pointer({ keys: '[MouseRight]', target: card })
    await userEvent.click(await page.findByRole('menuitem', { name: 'Unpin' }))
    await userEvent.pointer({
      keys: '[MouseRight]',
      target: canvas.getByText('Keyboard shortcuts')
    })
    await userEvent.click(await page.findByRole('menuitem', { name: 'Pin' }))
    await userEvent.pointer({
      keys: '[MouseRight]',
      target: canvas.getByText('Keyboard shortcuts')
    })
    await waitFor(() => expect(page.getByRole('menuitem', { name: 'Unpin' })).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('menuitem', { name: 'Unpin' })).not.toBeInTheDocument()
    )
  }
}

export const Rename: Story = {
  args: { scenario: 'Rename' },
  play: async ({ canvas, userEvent }) => {
    const input = await canvas.findByRole('textbox', { name: 'Rename workspace' })
    await expect(input).toHaveValue('Keyboard shortcuts')
    await userEvent.clear(input)
    await userEvent.type(input, 'Shortcut accessibility audit')
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText('Shortcut accessibility audit')).toBeVisible()
  }
}

export const WorkspaceMenu: Story = {
  args: { scenario: 'Card' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.pointer({
      keys: '[MouseRight]',
      target: canvas.getByText('Keyboard shortcuts')
    })
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByRole('menuitem', { name: 'Tags…' })).toBeVisible())
    await waitFor(() => expect(page.getByRole('menuitem', { name: 'Update' })).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('menuitem', { name: 'Tags…' })).not.toBeInTheDocument()
    )
  }
}

export const RemoteDisconnected: Story = {
  args: { scenario: 'Remote' },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole('button', { name: 'Connect to SSH host Build server' })
    ).toBeVisible()
  }
}

export const RemoteRetry: Story = {
  args: { scenario: 'RemoteRetry' },
  play: async ({ canvas, userEvent }) => {
    const retry = canvas.getByRole('button', { name: 'Retry SSH connection to Build server' })
    await expect(retry).toBeVisible()
    await userEvent.click(retry)
    await expect(await canvas.findByText('Project on SSH host Build server')).toBeInTheDocument()
    await expect(retry).not.toBeInTheDocument()
  }
}

export const Deleting: Story = {
  args: { scenario: 'Deleting' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Deleting…')).toBeVisible()
  }
}
