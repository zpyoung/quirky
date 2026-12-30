import type { Meta, StoryObj } from '@storybook/react-vite'
import { ShellScene, type ShellSceneProps } from './ShellScene'

type Args = Pick<ShellSceneProps, 'state' | 'width' | 'height'>

const meta: Meta<Args> = {
  title: 'Mobile/Shell',
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <ShellScene {...args} group="shell" globals={globals} />
}
export default meta

type Story = StoryObj<Args>

export const CheckingHost: Story = { args: { state: 'checking' } }
export const DownloadProgress: Story = { args: { state: 'progress' } }
export const OpeningWorkspace: Story = { args: { state: 'opening' } }
export const WaitingForFirstFrame: Story = { args: { state: 'first-frame' } }
export const Offline: Story = { args: { state: 'offline' } }
export const DownloadFailed: Story = { args: { state: 'download-failed' } }
export const WorkspaceStopped: Story = { args: { state: 'workspace-stopped' } }
export const WorkspaceCouldNotOpen: Story = { args: { state: 'workspace-could-not-open' } }
export const ProfileUnreadable: Story = { args: { state: 'profile-unreadable' } }
export const StatusUnreadable: Story = { args: { state: 'status-unreadable' } }
export const UnsupportedWebView: Story = { args: { state: 'unsupported-webview' } }
export const UpdateMobile: Story = { args: { state: 'update-mobile' } }
export const UpdateDesktop: Story = { args: { state: 'update-desktop' } }
export const RefreshWorkspace: Story = { args: { state: 'refresh-workspace' } }
export const RouteUnavailable: Story = { args: { state: 'route-unavailable' } }
export const WorkspaceServerUnreachable: Story = { args: { state: 'workspace-server-unreachable' } }
export const CachedWorkspaceNotice: Story = { args: { state: 'cached-workspace' } }
export const McpServersOffline: Story = { args: { state: 'mcp-offline' } }
export const McpServerEditor: Story = { args: { state: 'mcp-editor' } }
export const McpServerEditorPopulated: Story = { args: { state: 'mcp-editor-populated' } }
export const McpServerEditorSaving: Story = { args: { state: 'mcp-editor-saving' } }
export const PluginCatalog: Story = { args: { state: 'plugins' } }
export const PluginCatalogEmpty: Story = { args: { state: 'plugins-empty' } }
export const PluginCatalogOffline: Story = { args: { state: 'plugins-offline' } }
export const PluginPanelClosed: Story = { args: { state: 'plugin-panel-closed' } }
