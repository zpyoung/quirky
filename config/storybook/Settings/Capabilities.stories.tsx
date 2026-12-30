import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Toaster } from 'sonner'
import {
  resetAvatarDesktopStoreForTests,
  useAvatarDesktopStore
} from '@/components/avatar/use-avatar-state'
import { AvatarSettingsSection } from '@/components/settings/AvatarSettingsSection'
import { ComputerUsePane } from '@/components/settings/ComputerUsePane'
import { LinearAgentSkillPane } from '@/components/settings/LinearAgentSkillPane'
import { PeersPane } from '@/components/settings/PeersPane'
import { ActiveSettingsSectionProvider } from '@/components/settings/SettingsSection'
import { SettingsHostScopeUnavailableNotice } from '@/components/settings/SettingsHostScopePicker'
import { McpServersPane } from '@/components/settings/mcp-servers/McpServersPane'
import { VoicePane } from '@/components/settings/voice/VoicePane'
import { QUIRKY_LINEAR_SKILL_NAME } from '@/lib/agent-feature-install-commands'
import { getProviderRuntimeContextKey } from '@/lib/provider-runtime-context'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  refreshLocalRuntimeCapabilities,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/local-runtime-capabilities'
import { useAppStore } from '@/store'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'
import { DEFAULT_AVATAR_SETTINGS } from '../../../src/shared/avatar/avatar-types'
import type { ComputerUsePermissionStatusResult } from '../../../src/shared/computer-use-permissions-types'
import { getDefaultVoiceSettings } from '../../../src/shared/constants'
import {
  ALL_MCP_SERVER_WORKSPACES,
  type McpHostList
} from '../../../src/shared/mcp-servers/mcp-servers'
import type { AvatarStateResult } from '../../../src/shared/rpc-contract/avatar-params'
import type { SpeechModelManifest } from '../../../src/shared/speech/speech-types'
import {
  fixtureTime,
  installAiFixture,
  localHost,
  skillBridges,
  skillResult,
  unresolved,
  useAiFixture,
  useAiSettings
} from './ai-data'

function Linear({ installed }: { installed: boolean }) {
  const { settings } = useAiSettings({ visibleTaskProviders: ['linear'] })
  const ready = useAiFixture(() =>
    installAiFixture(
      {
        settings,
        settingsSearchQuery: '',
        linearStatus: { connected: true, viewer: null },
        linearStatusChecked: true,
        linearStatusContextKey: getProviderRuntimeContextKey(settings),
        checkLinearConnection: async () => {},
        openSettingsPage: () => {},
        openSettingsTarget: () => {}
      },
      { 'skills.discover': () => skillResult(installed ? QUIRKY_LINEAR_SKILL_NAME : undefined) },
      skillBridges
    )
  )
  return ready ? <LinearAgentSkillPane /> : null
}

function Avatar({ state }: { state: 'on' | 'off' | 'unavailable' }) {
  const { settings } = useAiSettings({
    avatar: { ...DEFAULT_AVATAR_SETTINGS, enabled: state === 'on' }
  })
  const ready = useAiFixture(() => {
    const capabilities = readLocalRuntimeCapabilitiesOrUnknown()
    const avatar = useAvatarDesktopStore.getState()
    resetAvatarDesktopStoreForTests()
    const cleanup = installAiFixture(
      { settings, settingsSearchQuery: '' },
      {
        'avatar.state': (): AvatarStateResult => ({
          needsYou: 0,
          items: [],
          session: {
            status: 'running',
            downReason: null,
            sessionId: 'avatar-fixture',
            providerSessionId: null,
            tabId: null,
            homeWorkspaceKey: null,
            engine: 'claude',
            fallbackUntil: null,
            restarts: [],
            turnOriginsByTurnId: {},
            pendingWakes: {},
            updatedAt: fixtureTime
          }
        }),
        'avatar.setEnabled': (params) => {
          if (
            typeof params !== 'object' ||
            params === null ||
            !('enabled' in params) ||
            typeof params.enabled !== 'boolean'
          ) {
            throw new Error('Invalid fixture avatar setting')
          }
          useAppStore.setState({
            settings: {
              ...settings,
              avatar: { ...DEFAULT_AVATAR_SETTINGS, enabled: params.enabled }
            }
          })
          return null
        }
      },
      {
        runtime: {
          getStatus: async () => ({
            runtimeId: 'storybook',
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: state === 'unavailable' ? [] : [AVATAR_RUNTIME_CAPABILITY]
          })
        }
      }
    )
    void refreshLocalRuntimeCapabilities()
    return () => {
      cleanup()
      setLocalRuntimeCapabilitiesForTests(capabilities)
      useAvatarDesktopStore.setState(avatar)
    }
  })
  return ready ? (
    <ActiveSettingsSectionProvider value="avatar">
      <AvatarSettingsSection />
    </ActiveSettingsSectionProvider>
  ) : null
}

function Peers({ configured }: { configured: boolean }) {
  const props = useAiSettings({
    consultPeers: configured
      ? [
          {
            id: 'reviewer',
            name: 'reviewer',
            agent: 'claude',
            model: 'sonnet',
            effort: null,
            color: 'peer-1'
          }
        ]
      : []
  })
  const ready = useAiFixture(() =>
    installAiFixture(
      { settings: props.settings, settingsSearchQuery: '', detectedAgentIds: ['claude'] },
      {},
      {
        runtime: {
          getStatus: async () => ({
            runtimeId: 'storybook',
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: []
          })
        }
      }
    )
  )
  return ready ? <PeersPane {...props} /> : null
}

type McpState = 'configured' | 'empty' | 'loading' | 'failed'

function Mcp({ state }: { state: McpState }) {
  const ready = useAiFixture(() =>
    installAiFixture(
      {},
      {
        'mcpServers.list': (): McpHostList | Promise<McpHostList> => {
          if (state === 'loading') {
            return unresolved()
          }
          if (state === 'failed') {
            throw new Error('The fixture MCP list could not be loaded')
          }
          return {
            servers:
              state === 'configured'
                ? [
                    {
                      id: 'docs-search',
                      name: 'Documentation search',
                      detail: 'https://docs.example.test/mcp',
                      transport: 'http',
                      secretNames: [],
                      targetSealed: false,
                      agentsOff: [],
                      workspaces: ALL_MCP_SERVER_WORKSPACES
                    }
                  ]
                : [],
            canSaveSecrets: true,
            agentsOff: [],
            chatAgents: ['claude'],
            terminalAgents: ['claude', 'codex']
          }
        },
        'mcpServers.discover': () => ({ servers: [] })
      },
      { mcpServers: { onChanged: () => () => {} } }
    )
  )
  return ready ? <McpServersPane host={localHost.target} /> : null
}

type ComputerState = 'granted' | 'not-granted' | 'unsupported' | 'checking'

function ComputerUse({ state }: { state: ComputerState }) {
  const ready = useAiFixture(() => {
    const status = (
      mode: Exclude<ComputerState, 'checking'>
    ): ComputerUsePermissionStatusResult => ({
      platform: 'darwin',
      helperAppPath: mode === 'unsupported' ? null : '/storybook/Computer Use.app',
      helperUnavailableReason: mode === 'unsupported' ? 'the helper app is missing' : null,
      permissions: [
        { id: 'accessibility', status: mode },
        { id: 'screenshots', status: mode }
      ]
    })
    let current = state === 'checking' ? null : status(state)
    return installAiFixture(
      { settingsSearchQuery: '', recordFeatureInteraction: async () => {} },
      { 'skills.discover': () => skillResult() },
      {
        ...skillBridges,
        computerUsePermissions: {
          getStatus: async () => current ?? unresolved<ComputerUsePermissionStatusResult>(),
          reset: async () => {
            current = status('not-granted')
            return { ...current, bundleId: 'test.storybook.computer-use' }
          },
          openSetup: async (request) => ({
            platform: 'darwin',
            helperAppPath: '/storybook/Computer Use.app',
            permissionId: request?.id,
            openedSettings: true,
            launchedHelper: false
          })
        }
      }
    )
  })
  return ready ? <ComputerUsePane /> : null
}

const speechModel: SpeechModelManifest = {
  id: 'fixture-local',
  label: 'Local English speech model',
  type: 'whisper',
  provider: 'local',
  language: 'en',
  languages: ['en'],
  sampleRate: 16_000,
  streaming: false,
  sizeBytes: 38_000_000
}

type VoiceState = 'empty' | 'configured' | 'permission-denied'

function Voice({ state }: { state: VoiceState }) {
  const hasModel = state !== 'empty'
  const props = useAiSettings({
    voice: {
      ...getDefaultVoiceSettings(),
      enabled: state === 'configured',
      sttModel: speechModel.id
    }
  })
  const ready = useAiFixture(() =>
    installAiFixture(
      {
        settings: props.settings,
        settingsSearchQuery: '',
        modelStates: hasModel ? [{ id: speechModel.id, status: 'ready' }] : [],
        refreshModelStates: async () => {},
        markFeatureTipsSeen: () => {}
      },
      {},
      {
        speech: {
          getCatalog: async () => (hasModel ? [speechModel] : []),
          getOpenAiApiKeyStatus: async () => ({ configured: false, protection: null }),
          onDownloadProgress: () => () => {}
        },
        developerPermissions: {
          request: async () => ({ id: 'microphone', status: 'denied', openedSystemSettings: false })
        }
      }
    )
  )
  return ready ? (
    <>
      <VoicePane {...props} writeSourceControlAiSettings={async () => {}} />
      <Toaster />
    </>
  ) : null
}

const meta = {
  title: 'Settings/Capabilities',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-4xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

export const LinearSkillInstalled: Story = {
  render: () => <Linear installed />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Manage keys' })).toBeVisible()
    await expect(await canvas.findByRole('button', { name: 'Update' })).toBeVisible()
  }
}

export const LinearSkillMissing: Story = {
  render: () => <Linear installed={false} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Manage keys' })).toBeVisible()
    await expect(await canvas.findByRole('button', { name: 'Re-check' })).toBeEnabled()
  }
}

export const AvatarConfigured: Story = {
  render: () => <Avatar state="on" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(/^Pins Avatar in the workspace/)).toBeVisible()
    const toggle = canvas.getByRole('switch', { name: 'Run the avatar' })
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeEnabled()
    await userEvent.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
  }
}

export const AvatarOff: Story = {
  render: () => <Avatar state="off" />,
  async play({ canvas }) {
    await expect(await canvas.findByText(/^Pins Avatar in the workspace/)).toBeVisible()
    const toggle = canvas.getByRole('switch', { name: 'Run the avatar' })
    await expect(toggle).toBeEnabled()
    await expect(toggle).not.toBeChecked()
  }
}

export const AvatarUnavailable: Story = {
  render: () => <Avatar state="unavailable" />,
  async play({ canvas }) {
    await expect(canvas.getByText("This host doesn't run the avatar.")).toBeVisible()
    await expect(canvas.getByRole('switch', { name: 'Run the avatar' })).toBeDisabled()
  }
}

export const PeersEmpty: Story = {
  render: () => <Peers configured={false} />,
  async play({ canvas }) {
    await expect(canvas.getByText('No saved peers yet')).toBeVisible()
  }
}

export const PeersConfigured: Story = {
  render: () => <Peers configured />,
  async play({ canvas, canvasElement, userEvent }) {
    const editReviewer = () => canvas.getByRole('button', { name: 'Edit reviewer' })
    // Focus reveals row actions in both the Storybook canvas and the browser runner.
    editReviewer().focus()
    await waitFor(() => expect(editReviewer()).toBeVisible())
    await userEvent.click(editReviewer())
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByRole('dialog', { name: 'Edit peer' })).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    editReviewer().focus()
    await waitFor(() => expect(editReviewer()).toBeVisible())
  }
}

export const McpConfigured: Story = {
  render: () => <Mcp state="configured" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Documentation search')).toBeVisible()
    await expect(canvas.getByText('https://docs.example.test/mcp')).toBeVisible()
  }
}

export const McpEmpty: Story = {
  render: () => <Mcp state="empty" />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText(/^No servers yet/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Add server' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByRole('dialog')).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const McpLoading: Story = {
  render: () => <Mcp state="loading" />,
  async play({ canvas }) {
    await expect(canvas.getByText('Loading MCP servers…')).toBeVisible()
  }
}

export const McpLoadFailed: Story = {
  render: () => <Mcp state="failed" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('The fixture MCP list could not be loaded')).toBeVisible()
  }
}

export const McpHostUnavailable: Story = {
  render: () => <SettingsHostScopeUnavailableNotice />,
  async play({ canvas }) {
    await expect(canvas.getByText(/^This server is no longer saved/)).toBeVisible()
  }
}

export const ComputerUseReady: Story = {
  render: () => <ComputerUse state="granted" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('Computer Use is ready.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Reset access' }))
    await expect(await canvas.findByText('Finish setup to use local apps.')).toBeVisible()
  }
}

export const ComputerUseNeedsPermission: Story = {
  render: () => <ComputerUse state="not-granted" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Finish setup to use local apps.')).toBeVisible()
    await expect(
      canvas.getByText('2 permissions required before agents can operate app windows.')
    ).toBeVisible()
  }
}

export const ComputerUseUnavailable: Story = {
  render: () => <ComputerUse state="unsupported" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Computer Use is unavailable.')).toBeVisible()
  }
}

export const ComputerUseChecking: Story = {
  render: () => <ComputerUse state="checking" />,
  async play({ canvas }) {
    await expect(canvas.getByText('Checking Computer Use access.')).toBeVisible()
  }
}

export const VoiceEmpty: Story = {
  render: () => <Voice state="empty" />,
  async play({ canvas }) {
    await expect(await canvas.findByText(/^Download a speech model below to start/)).toBeVisible()
    await expect(canvas.getByRole('switch', { name: 'Dictation' })).not.toBeChecked()
  }
}

export const VoiceConfigured: Story = {
  render: () => <Voice state="configured" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(speechModel.label)).toBeVisible()
    const toggle = canvas.getByRole('switch', { name: 'Dictation' })
    await expect(toggle).toBeChecked()
    await userEvent.click(toggle)
    await expect(toggle).not.toBeChecked()
  }
}

export const VoicePermissionDenied: Story = {
  render: () => <Voice state="permission-denied" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(speechModel.label)).toBeVisible()
    const toggle = canvas.getByRole('switch', { name: 'Dictation' })
    await userEvent.click(toggle)
    await waitFor(() =>
      expect(canvas.getByText(/^Microphone permission is required/)).toBeVisible()
    )
    await expect(toggle).toBeEnabled()
    await expect(toggle).not.toBeChecked()
  }
}
