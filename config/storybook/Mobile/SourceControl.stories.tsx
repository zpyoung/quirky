import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ComponentProps } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import { MOBILE_PAGE_READY, MobilePage } from './MobilePage'

type Args = Pick<ComponentProps<typeof MobilePage>, 'state' | 'width' | 'height'>

const meta: Meta<Args> = {
  title: 'Mobile/Source Control',
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <MobilePage {...args} route="source-control" globals={globals} />
}
export default meta

type Story = StoryObj<Args>

export const Typical: Story = {
  globals: { workspace: 'worktree' }
}

export const FolderWorkspace: Story = {
  globals: { workspace: 'folder', content: 'normal' },
  async play({ canvasElement, userEvent }) {
    const repository = await waitFor(async () => {
      const body = canvasElement.querySelector('iframe')?.contentDocument?.body
      if (!body) {
        throw new Error('Mobile source control is not ready.')
      }
      const row = within(body).getByRole('button', { name: '/storybook/studio' })
      await expect(row).toBeVisible()
      return { body, row }
    }, MOBILE_PAGE_READY)
    const mobile = within(repository.body)
    await userEvent.click(repository.row)
    await waitFor(async () => {
      await expect(mobile.getByText(/src\/layout\.ts/)).toBeVisible()
    })
    await userEvent.click(mobile.getByRole('button', { name: 'Back to session' }))
    await waitFor(async () => {
      await expect(mobile.getByRole('button', { name: '/storybook/studio' })).toBeVisible()
      await expect(mobile.queryByText(/src\/layout\.ts/)).not.toBeInTheDocument()
    })
  }
}

export const CleanWorktree: Story = { args: { state: 'empty' } }
export const Offline: Story = { args: { state: 'offline' } }
export const Reconnecting: Story = { args: { state: 'reconnecting' } }
export const CompactLandscape: Story = { args: { width: 667, height: 375 } }
export const Phone: Story = { args: { width: 390, height: 844 } }
export const Tablet: Story = { args: { width: 820, height: 1000 } }
