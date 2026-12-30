import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ComponentProps } from 'react'
import { ShellScene } from './ShellScene'

type Args = Pick<ComponentProps<typeof ShellScene>, 'state' | 'width' | 'height'>

const meta: Meta<Args> = {
  title: 'Mobile/Onboarding',
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <ShellScene {...args} group="pairing" globals={globals} />
}
export default meta

type Story = StoryObj<Args>

export const SessionChoice: Story = { args: { state: 'session-choice' } }
export const Permissions: Story = { args: { state: 'permissions' } }
export const SessionBusy: Story = { args: { state: 'session-busy' } }
export const PermissionsBusy: Story = { args: { state: 'permissions-busy' } }
export const SessionFailure: Story = { args: { state: 'session-failure' } }
export const PermissionsFailure: Story = { args: { state: 'permissions-failure' } }
export const ManualPairing: Story = { args: { state: 'manual-pairing' } }
export const InvalidCode: Story = { args: { state: 'invalid-code' } }
export const MissingCode: Story = { args: { state: 'missing-code' } }
export const Confirmation: Story = { args: { state: 'confirmation' } }
