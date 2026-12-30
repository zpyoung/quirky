import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ComponentProps } from 'react'
import { MobilePage } from './MobilePage'

type Args = Pick<ComponentProps<typeof MobilePage>, 'pane' | 'state' | 'width' | 'height'>

const meta: Meta<Args> = {
  title: 'Mobile/Session',
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <MobilePage {...args} route="session" globals={globals} />
}
export default meta

type Story = StoryObj<Args>

export const Terminal: Story = { args: { pane: 'terminal' } }
export const Chat: Story = { args: { pane: 'chat' } }
export const Browser: Story = { args: { pane: 'browser' } }
export const Offline: Story = { args: { state: 'offline' } }
export const Reconnecting: Story = { args: { state: 'reconnecting' } }
export const CompactLandscape: Story = { args: { width: 667, height: 375 } }
export const Phone: Story = { args: { width: 390, height: 844 } }
export const Tablet: Story = { args: { width: 820, height: 1000 } }
