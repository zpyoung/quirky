import type { Meta, StoryObj } from '@storybook/react-vite'
import { ShellScene, type ShellSceneProps } from './ShellScene'

type Args = Pick<ShellSceneProps, 'state' | 'height' | 'width'>

const meta = {
  title: 'Mobile/Hosts',
  render: (args, { globals }) => <ShellScene {...args} group="home" globals={globals} />
} satisfies Meta<Args>

export default meta

type Story = StoryObj<Args>

export const Unpaired: Story = { args: { state: 'empty' } }
export const Paired: Story = { args: { state: 'paired' } }
export const FailedCredentials: Story = { args: { state: 'failed-credentials' } }
export const AuthenticationRejected: Story = { args: { state: 'authentication-rejected' } }
export const TemporarilyUnavailable: Story = { args: { state: 'credentials-unavailable' } }
export const HostActions: Story = { args: { state: 'host-actions' } }
export const RemoveHost: Story = { args: { state: 'remove-host' } }
export const Usage: Story = { args: { state: 'usage' } }
export const Automations: Story = { args: { state: 'automations' } }
export const RootNavigation: Story = { args: { state: 'root-navigation' } }
