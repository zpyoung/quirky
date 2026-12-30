import type { Meta, StoryObj } from '@storybook/react-vite'
import { ShellScene } from './ShellScene'

type Args = { state: string; width?: number; height?: number }

const meta = {
  title: 'Mobile/Preferences',
  args: { state: 'menu' },
  render: (args, { globals }) => <ShellScene {...args} group="settings" globals={globals} />
} satisfies Meta<Args>

export default meta

type Story = StoryObj<typeof meta>

export const SettingsMenu: Story = {}
export const AppearanceSystem: Story = { args: { state: 'appearance-system' } }
export const AppearanceLight: Story = { args: { state: 'appearance-light' } }
export const TerminalUnpaired: Story = { args: { state: 'terminal-unpaired' } }
export const TerminalPaired: Story = { args: { state: 'terminal-paired' } }
export const VoiceDisconnected: Story = { args: { state: 'voice-disconnected' } }
export const VoiceConfigured: Story = { args: { state: 'voice-configured' } }
export const VoiceLoadError: Story = { args: { state: 'voice-load-error' } }
export const NotificationsEnabled: Story = { args: { state: 'notifications-enabled' } }
export const NotificationsDisabled: Story = { args: { state: 'notifications-disabled' } }
export const NotificationsBlocked: Story = { args: { state: 'notifications-blocked' } }
export const ChatUiEnabled: Story = { args: { state: 'chat-ui-enabled' } }
export const ChatUiDisabled: Story = { args: { state: 'chat-ui-disabled' } }
export const BrowserDesktop: Story = { args: { state: 'browser-desktop' } }
export const BrowserPhone: Story = { args: { state: 'browser-phone' } }
export const About: Story = { args: { state: 'about' } }
