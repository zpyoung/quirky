import type { Meta, StoryObj } from '@storybook/react-vite'
import { ShellScene } from './ShellScene'

type Args = { state: string }

const meta: Meta<Args> = {
  title: 'Mobile/Diagnostics',
  parameters: { layout: 'fullscreen' },
  render: ({ state }, { globals }) => (
    <ShellScene group="diagnostics" state={state} globals={globals} />
  )
}
export default meta

type Story = StoryObj<Args>

export const Troubleshoot: Story = { args: { state: 'troubleshoot' } }
export const ChecksRunning: Story = { args: { state: 'checks-running' } }
export const CheckResults: Story = { args: { state: 'check-results' } }
export const NetworkReconnecting: Story = { args: { state: 'network-reconnecting' } }
export const NetworkConnected: Story = { args: { state: 'network-connected' } }
export const NetworkNoEvents: Story = { args: { state: 'network-no-events' } }
export const NetworkNoHost: Story = { args: { state: 'network-no-host' } }
export const EditHost: Story = { args: { state: 'edit-host' } }
export const EditHostInvalidAddress: Story = { args: { state: 'edit-host-invalid' } }
export const EditHostSaveFailure: Story = { args: { state: 'edit-host-save-failure' } }
