import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { AutomationsSettingsPane } from '@/components/settings/AutomationsSettingsPane'
import { SessionHistorySettingsPane } from '@/components/settings/SessionHistorySettingsPane'
import { TasksPane } from '@/components/settings/TasksPane'
import { HandoffTemplatesPane } from '@/components/settings/fork-session-handoff/HandoffTemplatesPane'
import { MobileEmulatorSettingsPane } from '@/components/settings/MobileEmulatorSettingsPane'
import { FloatingWorkspacePane } from '@/components/settings/FloatingWorkspacePane'
import { useAppStore } from '@/store'
import type { AiVaultSearchStatus } from '../../../src/shared/ai-vault-search-types'
import { mergeForkSessionHandoffSettings } from '../../../src/shared/fork-session-handoff/handoff-settings-merge'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { replaceProperty } from '../Setup/setup-data'
import {
  idle,
  indexedSessions,
  pending,
  runtimeFixture,
  updateWorkflowSettings,
  useWorkflowSettings
} from './workflow-data'

const meta = {
  title: 'Settings/Workflows',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-3xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

type Workflow = 'automations' | 'session-search' | 'tasks' | 'handoff' | 'emulator' | 'floating'
type State =
  | 'default'
  | 'disabled'
  | 'checking'
  | 'offline'
  | 'indexing'
  | 'empty'
  | 'restricted'
  | 'save-failed'

function WorkflowPane({
  page,
  state,
  environment
}: {
  page: Workflow
  state: State
  environment: StoryEnvironment
}) {
  const settings = useWorkflowSettings(() => {
    switch (page) {
      case 'automations':
        return {
          environment,
          settings: { showAutomationsButton: state !== 'disabled' },
          store: { openAutomationsPage: () => {} }
        }
      case 'session-search': {
        const enabled = !['disabled', 'save-failed', 'restricted'].includes(state)
        let cleared = false
        return {
          environment,
          settings: { aiVaultSearch: { enabled, historyDays: null } },
          prepare:
            state === 'restricted'
              ? () => replaceProperty(window, '__QUIRKY_WEB_CLIENT__', true)
              : undefined,
          store: {
            runtimeEnvironments: [],
            setRuntimeEnvironments: () => {},
            markFeatureTipsSeen: () => {},
            showAiVaultSearch: () => {},
            closeSettingsPage: () => {}
          },
          api: {
            runtimeEnvironments: { list: async () => [] },
            aiVault: {
              searchStatus: async (): Promise<AiVaultSearchStatus> => {
                if (state === 'checking') {
                  return pending()
                }
                if (state === 'offline') {
                  throw new Error('Fixture index unavailable')
                }
                if (cleared) {
                  return { ...indexedSessions, filesIndexed: 0, messagesIndexed: 0 }
                }
                return state === 'indexing'
                  ? {
                      ...indexedSessions,
                      phase: 'indexing',
                      filesDue: 16,
                      lastSweepCompletedAt: null
                    }
                  : indexedSessions
              },
              clearSearchIndex: async () => {
                cleared = true
              }
            }
          }
        }
      }
      case 'tasks': {
        const disconnected = { connected: false, viewer: null }
        return {
          environment,
          settings: { visibleTaskProviders: ['github'] },
          store: {
            activeWorktreeId: null,
            activeRepoId: null,
            repos: [],
            preflightStatusChecked: state !== 'checking',
            preflightStatusContextKey: 'host',
            preflightStatusLoading: state === 'checking',
            preflightStatusError: state === 'offline' ? 'Could not contact provider' : null,
            preflightStatus: {
              git: { installed: true },
              gh: { installed: true, authenticated: state !== 'empty' },
              glab: { installed: false, authenticated: false }
            },
            jiraStatus: disconnected,
            jiraStatusChecked: true,
            jiraStatusContextKey: 'local',
            linearStatus: disconnected,
            linearStatusChecked: true,
            linearStatusContextKey: 'local',
            refreshPreflightStatus: async (options) => {
              if (state === 'offline' && options?.force) {
                useAppStore.setState({ preflightStatusError: null })
              }
            },
            checkLinearConnection: idle,
            checkJiraConnection: idle,
            openSettingsPage: () => {},
            openSettingsTarget: () => {}
          },
          api: {
            runtime: runtimeFixture((method) => {
              if (method === 'skills.discover') {
                return { skills: [], sources: [], scannedAt: 1 }
              }
              throw new Error(`Unexpected fixture request: ${method}`)
            })
          }
        }
      }
      case 'handoff':
        return {
          environment,
          settings: state === 'empty' ? { forkSessionHandoff: { templates: [] } } : {},
          store: {
            updateSettingsOrThrow: async (patch) => {
              const current = useAppStore.getState().settings
              if (current) {
                await updateWorkflowSettings(mergeForkSessionHandoffSettings(current, patch))
              }
            }
          }
        }
      case 'emulator': {
        let probes = 0
        return {
          environment,
          settings: { mobileEmulatorEnabled: state !== 'disabled' },
          store: { activeWorktreeId: null, activeRepoId: null, repos: [] },
          api: {
            shell: { pickDirectory: async () => '/fixture/android-sdk', openUrl: idle },
            runtime: runtimeFixture((method) => {
              if (method === 'skills.discover') {
                return { skills: [], sources: [], scannedAt: 1 }
              }
              if (method !== 'emulator.availability') {
                throw new Error(`Unexpected fixture request: ${method}`)
              }
              if (state === 'checking') {
                return pending()
              }
              if (state === 'offline' && probes++ === 0) {
                throw new Error('Emulator probe unavailable')
              }
              return {
                platform: 'darwin',
                available: true,
                message: 'Simulator ready',
                devices: [{ name: 'iPhone 16', udid: 'fixture-device', state: 'Shutdown' }],
                simctl: { ok: true },
                serveSim: { ok: true },
                android: { sdkFound: false, message: 'Android SDK not configured' }
              }
            })
          }
        }
      }
      case 'floating':
        return {
          environment,
          settings: { floatingTerminalEnabled: state !== 'disabled', floatingTerminalCwd: '~' },
          prepare:
            state === 'restricted'
              ? () => replaceProperty(window, '__QUIRKY_WEB_CLIENT__', true)
              : undefined,
          api: {
            app: {
              getFloatingTerminalCwd: async (request) =>
                request?.path === '~' ? '/Users/story' : '/fixture/scratch',
              pickFloatingWorkspaceDirectory: async () => '/fixture/scratch'
            }
          },
          store: { recordFeatureInteraction: idle }
        }
    }
  })
  if (!settings) {
    return null
  }
  switch (page) {
    case 'automations':
      return <AutomationsSettingsPane settings={settings} updateSettings={updateWorkflowSettings} />
    case 'session-search':
      return (
        <SessionHistorySettingsPane
          settings={settings}
          updateSettings={
            state === 'save-failed'
              ? async () => {
                  throw new Error('Fixture write rejected')
                }
              : updateWorkflowSettings
          }
        />
      )
    case 'tasks':
      return <TasksPane settings={settings} updateSettings={updateWorkflowSettings} />
    case 'handoff':
      return <HandoffTemplatesPane />
    case 'emulator':
      return (
        <MobileEmulatorSettingsPane settings={settings} updateSettings={updateWorkflowSettings} />
      )
    case 'floating':
      return <FloatingWorkspacePane settings={settings} updateSettings={updateWorkflowSettings} />
  }
}

function workflow(page: Workflow, state: State = 'default'): Story['render'] {
  return (_, { globals }) => (
    <WorkflowPane
      key={`${page}-${state}`}
      page={page}
      state={state}
      environment={storyEnvironment(globals)}
    />
  )
}

export const Automations: Story = {
  render: workflow('automations'),
  async play({ canvas, userEvent }) {
    const control = canvas.getByRole('switch', { name: 'Show Automations Button' })
    await expect(control).toBeChecked()
    await userEvent.click(control)
    await expect(control).not.toBeChecked()
    await userEvent.keyboard(' ')
    await expect(control).toBeChecked()
  }
}
export const AutomationsShortcutHidden: Story = {
  render: workflow('automations', 'disabled'),
  async play({ canvas }) {
    await expect(canvas.getByRole('switch', { name: 'Show Automations Button' })).not.toBeChecked()
  }
}
export const AgentSessionSearch: Story = {
  render: workflow('session-search'),
  async play({ canvas }) {
    await expect(await canvas.findByText('24 sessions · 187 messages searchable')).toBeVisible()
  }
}
export const SessionSearchDisabled: Story = {
  render: workflow('session-search', 'disabled'),
  async play({ canvas }) {
    await expect(canvas.getByRole('switch', { name: /^Search sessions on/ })).not.toBeChecked()
  }
}
export const SessionSearchChecking: Story = {
  render: workflow('session-search', 'checking'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Checking…')).toBeVisible()
  }
}
export const SessionSearchIndexing: Story = {
  render: workflow('session-search', 'indexing'),
  async play({ canvas }) {
    await expect(
      await canvas.findByText('24 of 40 sessions · 187 messages searchable')
    ).toBeVisible()
  }
}
export const SessionSearchUnavailable: Story = {
  render: workflow('session-search', 'offline'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Could not check status. Retrying…')).toBeVisible()
  }
}
export const SessionSearchDesktopOnly: Story = {
  render: workflow('session-search', 'restricted'),
  async play({ canvas }) {
    await expect(canvas.getByRole('switch', { name: /^Search sessions on/ })).toBeDisabled()
  }
}
export const SessionSearchSaveFailure: Story = {
  render: workflow('session-search', 'save-failed'),
  async play({ canvas, userEvent }) {
    const control = canvas.getByRole('switch', { name: /^Search sessions on/ })
    await userEvent.click(control)
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Could not save. Try again.')
    await expect(control).not.toBeChecked()
  }
}
export const TaskSources: Story = {
  render: workflow('tasks'),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('button', { name: /^GitHub is shown in Tasks/ })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Show GitLab in Tasks' }))
    await expect(canvas.getByRole('button', { name: 'Hide GitHub from Tasks' })).toBeVisible()
  }
}
export const TaskSourcesUnconnected: Story = {
  render: workflow('tasks', 'empty'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Connect required')).toBeVisible()
  }
}
export const TaskSourcesChecking: Story = {
  render: workflow('tasks', 'checking'),
  async play({ canvas }) {
    await expect((await canvas.findAllByText('Checking…'))[0]).toBeVisible()
  }
}
export const TaskSourceStatusUnavailable: Story = {
  render: workflow('tasks', 'offline'),
  async play({ canvas, userEvent }) {
    const unavailable = await canvas.findByText('Status unavailable')
    await expect(unavailable).toBeVisible()
    const showSetup = canvas.queryByRole('button', { name: 'Show GitHub setup steps' })
    if (showSetup) {
      await userEvent.click(showSetup)
    }
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await expect(await canvas.findByText('Ready', { exact: true })).toBeVisible()
  }
}
export const SessionHandoff: Story = {
  render: workflow('handoff'),
  async play({ canvas, userEvent, canvasElement }) {
    await expect(canvas.getByRole('button', { name: 'Reset to defaults' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: 'Add template' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog')
    await waitFor(() => expect(dialog).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await userEvent.click(canvas.getByRole('button', { name: 'Add template' }))
    const editor = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await userEvent.type(editor.getByRole('textbox', { name: 'Name' }), 'Review release notes')
    await userEvent.type(
      editor.getByRole('textbox', { name: 'Instructions' }),
      'Check user-visible changes before publishing.'
    )
    await userEvent.click(editor.getByRole('button', { name: 'Save template' }))
    await expect(await canvas.findByText('Review release notes')).toBeVisible()
  }
}
export const SessionHandoffWithoutTemplates: Story = {
  render: workflow('handoff', 'empty'),
  async play({ canvas, userEvent, canvasElement }) {
    await expect(canvas.getByText(/^0 of \d+ templates$/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Reset to defaults' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Reset handoff templates?'
    })
    await userEvent.click(within(dialog).getByRole('button', { name: /reset/i }))
    await expect(await canvas.findByText(/^[1-9]\d* of \d+ templates$/)).toBeVisible()
  }
}
export const MobileEmulator: Story = {
  render: workflow('emulator'),
  async play({ canvas }) {
    await expect(await canvas.findByText('1 emulator device detected.')).toBeVisible()
  }
}
export const MobileEmulatorDisabled: Story = {
  render: workflow('emulator', 'disabled'),
  async play({ canvas }) {
    await expect(
      canvas.getByRole('button', { name: 'Refresh emulator availability' })
    ).toBeDisabled()
  }
}
export const MobileEmulatorChecking: Story = {
  render: workflow('emulator', 'checking'),
  async play({ canvas }) {
    await expect(canvas.getByText('Checking...', { selector: '[data-slot="badge"]' })).toBeVisible()
    await expect(
      canvas.getByRole('button', { name: 'Refresh emulator availability' })
    ).toBeDisabled()
  }
}
export const MobileEmulatorNeedsSetup: Story = {
  render: workflow('emulator', 'offline'),
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('Needs setup')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh emulator availability' }))
    await expect(await canvas.findByText('1 emulator device detected.')).toBeVisible()
  }
}
export const FloatingWorkspace: Story = {
  render: workflow('floating'),
  async play({ canvas, userEvent }) {
    await userEvent.click(
      canvas.getByRole('button', { name: 'Choose floating workspace directory' })
    )
    await expect(await canvas.findByDisplayValue('/fixture/scratch')).toBeVisible()
  }
}
export const FloatingWorkspaceDisabled: Story = {
  render: workflow('floating', 'disabled'),
  async play({ canvas }) {
    await expect(canvas.getByRole('switch', { name: 'Enable workspace tools' })).not.toBeChecked()
  }
}
export const FloatingWorkspaceDesktopOnly: Story = {
  render: workflow('floating', 'restricted'),
  async play({ canvas }) {
    await expect(canvas.getByRole('switch', { name: 'Enable workspace tools' })).toBeDisabled()
  }
}
