import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import TabGroupSplitLayout from '@/components/tab-group/TabGroupSplitLayout'
import { useAppStore } from '@/store'
import type { TabGroupLayoutNode } from '../../../src/shared/tab-types'
import {
  makeGroup,
  makeTerminal,
  makeUnifiedTerminal,
  primaryGroupId,
  secondaryGroupId,
  useShellFixture,
  worktreeId
} from './tab-data'

const primary: TabGroupLayoutNode = { type: 'leaf', groupId: primaryGroupId }
const secondary: TabGroupLayoutNode = { type: 'leaf', groupId: secondaryGroupId }

function GroupLayout({ direction }: { direction?: 'horizontal' | 'vertical' }) {
  const ready = useShellFixture(() => {
    const terminal = makeTerminal(0, 'Dev server')
    const tab = makeUnifiedTerminal(terminal)
    const layout: TabGroupLayoutNode = direction
      ? { type: 'split', direction, first: primary, second: secondary, ratio: 0.58 }
      : primary
    return {
      activeWorktreeId: worktreeId,
      activeGroupIdByWorktree: { [worktreeId]: primaryGroupId },
      tabsByWorktree: { [worktreeId]: [terminal] },
      unifiedTabsByWorktree: { [worktreeId]: [tab] },
      groupsByWorktree: {
        [worktreeId]: [
          makeGroup(primaryGroupId, [tab]),
          ...(direction ? [makeGroup(secondaryGroupId, [])] : [])
        ]
      },
      layoutByWorktree: { [worktreeId]: layout },
      focusGroup: (_worktreeId, groupId) =>
        useAppStore.setState({ activeGroupIdByWorktree: { [worktreeId]: groupId } }),
      closeEmptyGroup: (_worktreeId, groupId) => {
        if (groupId !== secondaryGroupId) {
          return false
        }
        useAppStore.setState({
          groupsByWorktree: { [worktreeId]: [makeGroup(primaryGroupId, [tab])] },
          activeGroupIdByWorktree: { [worktreeId]: primaryGroupId },
          layoutByWorktree: { [worktreeId]: primary }
        })
        return true
      }
    }
  })
  const layout = useAppStore((state) => state.layoutByWorktree[worktreeId])
  const focusedGroupId = useAppStore((state) => state.activeGroupIdByWorktree[worktreeId])
  return ready && layout ? (
    <div className="flex h-96 w-full bg-background text-foreground">
      <TabGroupSplitLayout
        layout={layout}
        worktreeId={worktreeId}
        focusedGroupId={focusedGroupId}
        isWorktreeActive
      />
    </div>
  ) : null
}

const meta = {
  title: 'Shell/Groups',
  decorators: [
    (Story) => (
      <ConfirmationDialogProvider>
        <Story />
      </ConfirmationDialogProvider>
    )
  ]
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const SingleGroup: Story = {
  render: () => <GroupLayout />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Dev server')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Pane Actions' })).not.toBeInTheDocument()
  }
}

export const SideBySide: Story = {
  render: () => <GroupLayout direction="horizontal" />,
  async play({ canvas, userEvent }) {
    const [, second] = await canvas.findAllByRole('button', { name: 'Pane Actions' })
    await userEvent.click(second)
    await expect(second.closest('[data-tab-group-strip-id]')).toHaveAttribute(
      'data-tab-group-focused',
      'true'
    )
    await userEvent.keyboard('{Escape}')
  }
}

export const Stacked: Story = {
  render: () => <GroupLayout direction="vertical" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Dev server')).toBeVisible()
    const [first, second] = canvas.getAllByRole('button', { name: 'Pane Actions' })
    await expect(first.closest('[data-tab-group-strip-id]')).toHaveAttribute(
      'data-tab-group-focused',
      'true'
    )
    await expect(second.closest('[data-tab-group-strip-id]')).toHaveAttribute(
      'data-tab-group-focused',
      'false'
    )
  }
}

export const CloseEmptySplit: Story = {
  render: () => <GroupLayout direction="horizontal" />,
  async play({ canvas, canvasElement, userEvent }) {
    const [, second] = await canvas.findAllByRole('button', { name: 'Pane Actions' })
    await userEvent.click(second)
    const close = await within(canvasElement.ownerDocument.body).findByRole('menuitem', {
      name: 'Close split pane'
    })
    await userEvent.click(close)
    await expect(canvas.queryByRole('button', { name: 'Pane Actions' })).not.toBeInTheDocument()
    await expect(canvas.getByText('Dev server')).toBeVisible()
  }
}
