import { useCallback, useState } from 'react'
import { useAppStore } from '@/store'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor } from 'storybook/test'
import { Toaster } from 'sonner'
import AvatarPane from '@/components/avatar/AvatarPane'
import { useAvatarDesktopStore } from '@/components/avatar/use-avatar-state'
import { WorkflowSettings } from '@/components/settings/WorkflowSettings'
import { VoiceDictationSettings } from '@/components/settings/voice/VoiceDictationSettings'
import {
  handleVoiceDictationToggle,
  voiceDictationPermissionToasts
} from '@/components/settings/voice/voice-dictation-toggle'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '../../../src/shared/agent-session-wire'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'
import { DEFAULT_AVATAR_SETTINGS } from '../../../src/shared/avatar/avatar-types'
import {
  MERCURY_PROFILES_CAPABILITY,
  type MercuryProfilesListResult
} from '../../../src/shared/mercury-profiles'
import { getDefaultSettings, getDefaultVoiceSettings } from '../../../src/shared/constants'
import { CHAT_WORKFLOW_CAPABILITY } from '../../../src/shared/plugins/chat-workflow'
import {
  WorkflowPreferencesParams,
  type WorkflowRoute
} from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import type {
  AvatarStateResult,
  AvatarThreadResult
} from '../../../src/shared/rpc-contract/avatar-params'
import type {
  SpeechModelManifest,
  SpeechModelState,
  VoiceSettings
} from '../../../src/shared/speech/speech-types'
import { storyEnvironment } from '../environment'
import {
  dashboardRepos,
  installAppStoryState,
  installRuntimeStory,
  runtimeFailure,
  runtimeResult,
  ScopedStory
} from './dashboard-data'

const thread: AvatarThreadResult = {
  sessionId: '12341234-1234-4123-8123-123412341234',
  tabId: 'storybook-avatar',
  worktreeId: 'storybook-avatar-home'
}
const cursor = { epoch: 'storybook-avatar-journal', sequence: 0 }
const history: AgentSessionHistoryPage = {
  sessionId: thread.sessionId,
  epoch: cursor.epoch,
  fence: 1,
  direction: 'tail',
  items: [],
  submissions: [],
  removedItemIds: [],
  window: { oldest: null, newest: null, nextCursor: cursor },
  liveCursor: cursor,
  hasOlder: false,
  hasNewer: false
}
const snapshot: AgentSessionSubscribeEvent = {
  type: 'snapshot',
  sessionId: thread.sessionId,
  page: history,
  fence: 1
}

type AvatarScenario =
  | 'running'
  | 'starting'
  | 'off'
  | 'unavailable'
  | 'unreachable'
  | 'usage'
  | 'stopped'
  | 'mercury-blocked'
  | 'mercury-ready'
  | 'chat-disabled'

const avatarProfiles = (scenario: AvatarScenario): MercuryProfilesListResult => ({
  runtime: { available: true },
  consentRevision: 1,
  profiles: [
    {
      profileKey: 'storybook-avatar',
      role: 'avatar',
      botId: null,
      engine: 'mercury',
      model: 'claude-sonnet-5-5',
      storeGeneration: 0,
      paused: false,
      archivedAt: null,
      consent: null,
      credential: { present: false, fingerprint: null, updatedAt: null },
      readiness:
        scenario === 'mercury-ready'
          ? { state: 'ready' }
          : { state: 'blocked', reason: 'connection-required' },
      providerFault: null,
      soul: null
    }
  ]
})

function enableStoryAvatar(): void {
  const settings = useAppStore.getState().settings
  if (settings) {
    useAppStore.setState({
      settings: { ...settings, avatar: { ...DEFAULT_AVATAR_SETTINGS, enabled: true } }
    })
  }
}

function installAvatar(scenario: AvatarScenario) {
  const saved = useAvatarDesktopStore.getState()
  const enabled = scenario !== 'off'
  const available = scenario !== 'unavailable'
  let connectionRefused = scenario === 'unreachable'
  const showThread =
    scenario === 'running' || scenario === 'chat-disabled' || scenario === 'stopped'
  const downReason = !enabled
    ? 'disabled'
    : scenario === 'usage'
      ? 'usage'
      : scenario === 'stopped'
        ? 'crashed'
        : scenario === 'mercury-blocked' || scenario === 'mercury-ready'
          ? 'no-eligible-engine'
          : null
  let state: AvatarStateResult = {
    session: {
      status: downReason ? 'down' : scenario === 'starting' ? 'starting' : 'running',
      downReason,
      sessionId: showThread ? thread.sessionId : null,
      providerSessionId: null,
      tabId: showThread ? thread.tabId : null,
      homeWorkspaceKey: showThread ? thread.worktreeId : null,
      engine: 'claude',
      fallbackUntil: null,
      restarts: [],
      turnOriginsByTurnId: {},
      pendingWakes: {},
      updatedAt: 0
    },
    needsYou: 0,
    items: []
  }
  const seed = {
    available,
    state: available ? state : null,
    readError: connectionRefused ? 'The Avatar host did not answer.' : null,
    rules: { rules: [], workstreamRules: [] },
    log: [],
    thread: showThread ? thread : null
  }
  useAvatarDesktopStore.setState(seed)
  const restoreApp = installAppStoryState({
    repos: dashboardRepos,
    settings: {
      ...getDefaultSettings('/storybook'),
      avatar: { ...DEFAULT_AVATAR_SETTINGS, enabled },
      chatPluginEnabled: scenario !== 'chat-disabled'
    }
  })
  const restoreRuntime = installRuntimeStory(
    available ? [AVATAR_RUNTIME_CAPABILITY, MERCURY_PROFILES_CAPABILITY] : [],
    {
      call: async ({ method }) => {
        switch (method) {
          case 'avatar.state':
            if (connectionRefused) {
              connectionRefused = false
              return runtimeFailure('unavailable', 'The Avatar host did not answer.')
            }
            return runtimeResult(
              scenario === 'unreachable'
                ? { ...state, session: { ...state.session, status: 'starting' } }
                : state
            )
          case 'avatar.setEnabled':
            state = {
              ...state,
              session: { ...state.session, status: 'starting', downReason: null }
            }
            enableStoryAvatar()
            return runtimeResult(undefined)
          case 'mercuryProfiles.list':
            return runtimeResult(avatarProfiles(scenario))
          case 'avatar.rules':
            return runtimeResult(seed.rules)
          case 'avatar.log':
            return runtimeResult({ entries: [] })
          case 'avatar.thread':
            return runtimeResult(seed.thread)
          case 'agentSession.history':
            return runtimeResult({ ok: true, page: history })
          case 'agentSession.hold':
          case 'agentSession.release':
            return runtimeResult(undefined)
          default:
            return runtimeFailure('method_not_found', method)
        }
      },
      subscribe: async ({ method }, receive) => {
        if (method === 'agentSession.subscribe') {
          receive(runtimeResult(snapshot))
        }
        return { unsubscribe: () => {}, sendBinary: () => {} }
      }
    }
  )
  return () => {
    restoreRuntime()
    restoreApp()
    useAvatarDesktopStore.setState(saved)
  }
}

function AvatarSurface({ scenario }: { scenario: AvatarScenario }) {
  const install = useCallback(() => installAvatar(scenario), [scenario])
  return (
    <ScopedStory key={scenario} install={install}>
      <div className="mx-auto flex h-screen w-full max-w-2xl flex-col border-x border-border bg-background">
        <AvatarPane visible focused />
      </div>
    </ScopedStory>
  )
}

const workflow: WorkflowRoute = {
  pluginKey: 'storybook.release-notes',
  generation: 'storybook',
  revision: '1',
  workflow: {
    id: 'release-notes',
    title: 'Release notes',
    slashCommand: 'release-notes',
    handler: 'release-notes',
    schemaVersion: 1,
    surfaces: ['composer', 'transcript'],
    tools: [{ id: 'draft-notes', description: 'Draft release notes', input: 'text' }],
    preferences: [{ id: 'guidance', label: 'Release notes instructions', maxLength: 1000 }]
  }
}
const initialInstructions = 'Mention breaking changes first.'
const updatedInstructions = 'Start with customer-facing fixes.'

function installWorkflow() {
  let preferences = { guidance: initialInstructions }
  return installRuntimeStory([CHAT_WORKFLOW_CAPABILITY], {
    call: async ({ method, params }) => {
      if (method === 'plugins.workflowCatalog') {
        return runtimeResult([workflow])
      }
      if (method === 'plugins.workflowPreferences') {
        const parsed = WorkflowPreferencesParams.safeParse(params)
        if (parsed.success) {
          if (parsed.data.values?.guidance !== undefined) {
            preferences = { guidance: parsed.data.values.guidance }
          }
          return runtimeResult(preferences)
        }
      }
      return runtimeFailure('method_not_found', method)
    }
  })
}

const onWorkflowDirtyChange = fn<(dirty: boolean) => void>()

function WorkflowPromptsSurface() {
  return (
    <ScopedStory install={installWorkflow}>
      <div className="mx-auto max-w-xl p-8">
        <WorkflowSettings onDirtyChange={onWorkflowDirtyChange} />
      </div>
    </ScopedStory>
  )
}

const model: SpeechModelManifest = {
  id: 'storybook-local',
  label: 'Local English',
  type: 'whisper',
  provider: 'local',
  language: 'en',
  languages: ['en'],
  sampleRate: 16000,
  streaming: false
}

function VoiceSurface({ scenario }: { scenario: 'ready' | 'missing' | 'denied' | 'pending' }) {
  const [voiceSettings, setVoiceSettings] = useState(() => ({
    ...getDefaultVoiceSettings(),
    enabled: false,
    sttModel: model.id
  }))
  const [permissionPending, setPermissionPending] = useState(false)
  const selectedState: SpeechModelState | undefined =
    scenario === 'missing' ? undefined : { id: model.id, status: 'ready' }
  const update = (patch: Partial<VoiceSettings>): void =>
    setVoiceSettings((current) => ({ ...current, ...patch }))
  return (
    <div className="mx-auto max-w-2xl p-8">
      <Toaster />
      <VoiceDictationSettings
        catalogLoaded
        selectedModel={selectedState ? model : undefined}
        selectedState={selectedState}
        voiceSettings={voiceSettings}
        permissionPending={permissionPending}
        onUpdateVoiceSettings={update}
        onToggleVoiceDictation={() =>
          void handleVoiceDictationToggle({
            voiceEnabled: voiceSettings.enabled,
            markFeatureTipsSeen: () => {},
            updateVoiceSettings: update,
            requestMicrophonePermission: async () =>
              scenario === 'pending'
                ? new Promise(() => {})
                : {
                    id: 'microphone',
                    status: scenario === 'denied' ? 'denied' : 'granted',
                    openedSystemSettings: false
                  },
            setPermissionPending,
            ...voiceDictationPermissionToasts
          })
        }
      />
    </div>
  )
}

const meta = {
  title: 'Agents/Avatar',
  component: AvatarPane,
  args: { visible: true, focused: true },
  render: (_, { globals }) => (
    <AvatarSurface
      scenario={storyEnvironment(globals).connection === 'offline' ? 'unreachable' : 'running'}
    />
  )
} satisfies Meta<typeof AvatarPane>

export default meta
type Story = StoryObj<typeof meta>

export const EmptyConversation: Story = {
  async play({ canvas }) {
    await expect(
      await canvas.findByText(/your way into everything running in Quirky/)
    ).toBeVisible()
    await expect(canvas.getByText(/2 projects, nothing waiting on you/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Rules (0)' })).toBeVisible()
  }
}

export const Starting: Story = {
  render: () => <AvatarSurface scenario="starting" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('The avatar is starting…')).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Message the avatar' })).toBeDisabled()
  }
}

export const TurnedOff: Story = {
  render: () => <AvatarSurface scenario="off" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(/The avatar is off/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Turn on' }))
    await expect(await canvas.findByText('The avatar is starting…')).toBeVisible()
  }
}

export const UnsupportedHost: Story = {
  render: () => <AvatarSurface scenario="unavailable" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Avatar is unavailable on this host.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Send' })).toBeDisabled()
  }
}

export const ConnectionLost: Story = {
  render: () => <AvatarSurface scenario="unreachable" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(/Could not reach Avatar/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('The avatar is starting…')).toBeVisible()
  }
}

export const UsageLimit: Story = {
  render: () => <AvatarSurface scenario="usage" />,
  async play({ canvas }) {
    await expect(await canvas.findByText(/ran out of usage/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Send' })).toBeDisabled()
  }
}

export const MercuryBlocked: Story = {
  render: () => <AvatarSurface scenario="mercury-blocked" />,
  async play({ canvas }) {
    await expect(await canvas.findByText(/Reconnect the selected provider/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Open settings' })).toBeEnabled()
  }
}

export const MercuryReadyToRestart: Story = {
  render: () => <AvatarSurface scenario="mercury-ready" />,
  tags: ['snapshot-initial'],
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(/Mercury is ready/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Restart' }))
    await expect(await canvas.findByText('The avatar is starting…')).toBeVisible()
  }
}

export const StoppedWithHistory: Story = {
  render: () => <AvatarSurface scenario="stopped" />,
  async play({ canvas }) {
    await expect(
      await canvas.findByRole('group', { name: 'Conversation history (read only)' })
    ).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'Restart' })).toBeEnabled()
    await expect(canvas.getByRole('textbox', { name: 'Message the avatar' })).toBeDisabled()
  }
}

export const ChatDisabled: Story = {
  render: () => <AvatarSurface scenario="chat-disabled" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Enable Chat to send Avatar a message.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Plugin settings' })).toBeVisible()
  }
}

export const WorkflowPrompts: Story = {
  render: () => <WorkflowPromptsSurface />,
  async play({ canvas, userEvent }) {
    const label = 'Release notes instructions'
    const input = await canvas.findByRole('textbox', { name: label })
    await expect(input).toHaveValue(initialInstructions)
    await userEvent.clear(input)
    await userEvent.type(input, updatedInstructions)
    await expect(input).toHaveValue(updatedInstructions)
    await expect(onWorkflowDirtyChange).toHaveBeenLastCalledWith(true)
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onWorkflowDirtyChange).toHaveBeenLastCalledWith(false))
  }
}

export const VoiceDictation: Story = {
  render: () => <VoiceSurface scenario="ready" />,
  async play({ canvas, userEvent }) {
    const toggle = canvas.getByRole('switch', { name: 'Dictation' })
    await expect(toggle).not.toBeChecked()
    await userEvent.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    await userEvent.click(toggle)
    await expect(toggle).not.toBeChecked()
  }
}

export const VoiceModelMissing: Story = {
  render: () => <VoiceSurface scenario="missing" />,
  async play({ canvas }) {
    await expect(canvas.getByText(/Download a speech model below to start/)).toBeVisible()
  }
}

export const VoicePermissionPending: Story = {
  render: () => <VoiceSurface scenario="pending" />,
  async play({ canvas, userEvent }) {
    const toggle = canvas.getByRole('switch', { name: 'Dictation' })
    await userEvent.click(toggle)
    await expect(toggle).toBeDisabled()
    await expect(toggle).toHaveAttribute('aria-busy', 'true')
  }
}

export const VoicePermissionDenied: Story = {
  render: () => <VoiceSurface scenario="denied" />,
  async play({ canvas, userEvent }) {
    const toggle = canvas.getByRole('switch', { name: 'Dictation' })
    await userEvent.click(toggle)
    await waitFor(() =>
      expect(
        canvas.getByText('Microphone permission is required before enabling voice dictation.')
      ).toBeVisible()
    )
    await expect(toggle).not.toBeChecked()
  }
}
