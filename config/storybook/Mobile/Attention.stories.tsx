import type { Meta, StoryObj } from '@storybook/react-vite'
import { ShellScene } from './ShellScene'

type Args = { state: string }

const meta = {
  title: 'Mobile/Attention',
  render: ({ state }, { globals }) => (
    <ShellScene group="attention" state={state} globals={globals} />
  )
} satisfies Meta<Args>

export default meta

type Story = StoryObj<Args>

export const NeedsYouEmpty: Story = { args: { state: 'empty' } }
export const NeedsYouWaiting: Story = { args: { state: 'waiting' } }
export const NeedsYouRecent: Story = { args: { state: 'recent' } }
export const NeedsYouUnavailable: Story = { args: { state: 'unavailable' } }

export const AvatarLoading: Story = { args: { state: 'avatar-loading' } }
export const AvatarWaiting: Story = { args: { state: 'avatar-waiting' } }
export const AvatarDisabled: Story = { args: { state: 'avatar-disabled' } }
export const AvatarUnavailable: Story = { args: { state: 'avatar-unavailable' } }

export const AvatarRulesEmpty: Story = { args: { state: 'rules-empty' } }
export const AvatarRulesLoading: Story = { args: { state: 'rules-loading' } }
export const AvatarRulesPopulated: Story = { args: { state: 'rules-populated' } }
export const AvatarRulesUnavailable: Story = { args: { state: 'rules-unavailable' } }

export const BotsEmpty: Story = { args: { state: 'bots-empty' } }
export const BotsLoading: Story = { args: { state: 'bots-loading' } }
export const BotsPopulated: Story = { args: { state: 'bots-populated' } }
export const BotsUnavailable: Story = { args: { state: 'bots-unavailable' } }
