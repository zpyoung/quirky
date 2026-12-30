import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ComponentProps } from 'react'
import { MobilePage } from './MobilePage'

type Args = Pick<ComponentProps<typeof MobilePage>, 'state' | 'width' | 'height'>

const meta = {
  title: 'Mobile/Agent History',
  render: (args, { globals }) => <MobilePage {...args} route="agent-history" globals={globals} />
} satisfies Meta<Args>

export default meta

type Story = StoryObj<Args>

export const Default: Story = {}
export const Empty: Story = { args: { state: 'empty' } }
export const Overloaded: Story = { args: { state: 'overloaded' } }
export const LoadFailed: Story = { args: { state: 'error' } }
export const Retry: Story = { args: { state: 'retry' } }
export const Loading: Story = { args: { state: 'loading' } }
export const Offline: Story = { args: { state: 'offline' } }
export const Reconnecting: Story = { args: { state: 'reconnecting' } }

export const CompactLandscape: Story = { args: { width: 667, height: 375 } }
export const Phone: Story = { args: { width: 390, height: 844 } }
export const Tablet: Story = { args: { width: 820, height: 1180 } }
