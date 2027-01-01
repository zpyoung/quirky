import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ComponentProps } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import { MOBILE_PAGE_READY, MobilePage } from './MobilePage'

type Args = Pick<ComponentProps<typeof MobilePage>, 'state' | 'width' | 'height'>

const meta = {
  title: 'Mobile/Workspaces',
  render: (args, { globals }) => <MobilePage {...args} route="home" globals={globals} />
} satisfies Meta<Args>

export default meta

type Story = StoryObj<Args>

export const Default: Story = {
  globals: { workspace: 'worktree' }
}

export const FolderWorkspace: Story = {
  globals: { workspace: 'folder' },
  async play({ canvasElement }) {
    await waitFor(async () => {
      const body = canvasElement.querySelector('iframe')?.contentDocument?.body
      if (!body) {
        throw new Error('The mobile workspace list is not ready.')
      }
      const mobile = within(body)
      await expect(mobile.getByText('Mobile workspace')).toBeVisible()
      await expect(mobile.getByText('Folder')).toBeVisible()
    }, MOBILE_PAGE_READY)
  }
}

export const Empty: Story = { args: { state: 'empty' } }
export const Overloaded: Story = { args: { state: 'overloaded' } }
export const Offline: Story = { args: { state: 'offline' } }
export const Reconnecting: Story = { args: { state: 'reconnecting' } }

export const CompactLandscape: Story = { args: { width: 667, height: 375 } }
export const Phone: Story = { args: { width: 390, height: 844 } }
export const Tablet: Story = { args: { width: 820, height: 1180 } }
