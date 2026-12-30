import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ComponentProps } from 'react'
import { MobilePage } from './MobilePage'

type Args = Pick<ComponentProps<typeof MobilePage>, 'preview' | 'state' | 'width' | 'height'>

const meta: Meta<Args> = {
  title: 'Mobile/Preview',
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <MobilePage {...args} route="preview" globals={globals} />
}
export default meta

type Story = StoryObj<Args>

export const Markdown: Story = { args: { preview: 'markdown' } }
export const Text: Story = { args: { preview: 'text' } }
export const Image: Story = { args: { preview: 'image' } }
export const Html: Story = { name: 'HTML', args: { preview: 'html' } }
export const Pdf: Story = { name: 'PDF', args: { preview: 'pdf' } }
export const Video: Story = { args: { preview: 'video' } }
export const Audio: Story = { args: { preview: 'audio' } }
export const Loading: Story = { args: { state: 'loading' } }
export const LoadFailure: Story = { args: { state: 'error' } }
export const Retry: Story = { args: { state: 'retry' } }
export const Offline: Story = { args: { state: 'offline' } }
export const Reconnecting: Story = { args: { state: 'reconnecting' } }
export const CompactLandscape: Story = { args: { width: 667, height: 375 } }
export const Phone: Story = { args: { width: 390, height: 844 } }
export const Tablet: Story = { args: { width: 820, height: 1000 } }
