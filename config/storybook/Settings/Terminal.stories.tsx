import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { TerminalPane } from '@/components/settings/TerminalPane'
import { QuickCommandsPane } from '@/components/settings/QuickCommandsPane'
import { getScreenSubmitShortcutLabel } from '@/lib/screen-submit-shortcut'
import { useAppStore } from '@/store'
import type { PtyManagementSession } from '../../../src/preload/api-types'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  idle,
  lintCommand,
  pending,
  updateWorkflowSettings,
  useWorkflowSettings
} from './workflow-data'

const meta = {
  title: 'Settings/Terminal',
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
type State =
  | 'default'
  | 'custom-shell'
  | 'invalid-shell'
  | 'loading-sessions'
  | 'sessions'
  | 'permission'
  | 'commands'
  | 'empty-commands'
  | 'add-command'

function TerminalWorkflow({ state, environment }: { state: State; environment: StoryEnvironment }) {
  const [scrollbackMode, setScrollbackMode] = useState<'preset' | 'custom'>('preset')
  const settings = useWorkflowSettings(() => {
    const sessions: PtyManagementSession[] =
      state === 'sessions'
        ? [
            {
              sessionId: 'fixture-terminal',
              pid: 413,
              state: 'running',
              shellState: 'ready',
              isAlive: true,
              cwd: '/fixture/atlas',
              cols: 80,
              rows: 24,
              createdAt: 1,
              protocolVersion: 1
            }
          ]
        : []
    return {
      environment,
      settings: {
        terminalDefaultShell:
          state === 'invalid-shell'
            ? '/fixture/missing-shell'
            : state === 'custom-shell'
              ? '/bin/bash'
              : '',
        terminalDefaultShellArgs: state === 'custom-shell' ? ['--noprofile', '--norc'] : undefined,
        terminalQuickCommands: state === 'commands' ? [lintCommand] : []
      },
      store: {
        repos: [],
        activeRepoId: null,
        runtimeEnvironments: [],
        runtimeStatusByEnvironmentId: new Map(),
        runtimeTerminalQuickCommands: new Map(),
        tabsByWorktree: {},
        ptyIdsByTabId: {},
        recordFeatureInteraction: idle,
        upsertTerminalQuickCommand: async (host, command) => {
          if (host !== 'local') {
            return false
          }
          const commands = useAppStore.getState().settings?.terminalQuickCommands ?? []
          await updateWorkflowSettings({
            terminalQuickCommands: [...commands.filter(({ id }) => id !== command.id), command]
          })
          return true
        },
        deleteTerminalQuickCommand: async (host, id) => {
          if (host !== 'local') {
            return false
          }
          const commands = useAppStore.getState().settings?.terminalQuickCommands ?? []
          await updateWorkflowSettings({
            terminalQuickCommands: commands.filter((command) => command.id !== id)
          })
          return true
        }
      },
      api: {
        shell: { pathExists: async (path) => path === '/bin/bash' || path === '/bin/zsh' },
        pty: {
          management: {
            listSessions: async () =>
              state === 'loading-sessions'
                ? pending()
                : { sessions: [...sessions], degraded: false },
            macTccAttribution: async () => ({
              health: state === 'permission' ? 'severed' : 'intact',
              folderAccessMismatch: null
            }),
            killOne: async ({ sessionId }) => {
              const index = sessions.findIndex((session) => session.sessionId === sessionId)
              if (index === -1) {
                return { success: false }
              }
              sessions.splice(index, 1)
              return { success: true }
            },
            killAll: async () => ({ killedCount: sessions.splice(0).length, remainingCount: 0 }),
            restart: async () => {
              sessions.splice(0)
              return { success: true }
            },
            severedDaemon: async () => ({ severed: null }),
            restartSeveredDaemon: async () => ({ status: 'refused', reason: 'not-severed' }),
            resetFolderAccess: async () => ({ outcome: 'unsupported' }),
            asyncIoHealth: async () => {
              throw new Error('Not used by Terminal settings')
            }
          }
        }
      }
    }
  })
  if (!settings) {
    return null
  }
  if (state === 'commands' || state === 'empty-commands' || state === 'add-command') {
    return (
      <QuickCommandsPane
        settings={settings}
        addCommandIntentSignal={state === 'add-command' ? 1 : undefined}
      />
    )
  }
  return (
    <TerminalPane
      settings={settings}
      updateSettings={updateWorkflowSettings}
      scrollbackMode={scrollbackMode}
      setScrollbackMode={setScrollbackMode}
    />
  )
}

function terminal(state: State): Story['render'] {
  return (_, { globals }) => (
    <TerminalWorkflow key={state} state={state} environment={storyEnvironment(globals)} />
  )
}

export const TerminalDefaults: Story = {
  render: terminal('default'),
  async play({ canvas }) {
    await expect(canvas.getByText('Terminal shell', { exact: true })).toBeVisible()
    await expect(await canvas.findByText('No sessions.')).toBeVisible()
  }
}
export const CustomShell: Story = {
  render: terminal('custom-shell'),
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Custom shell executable' })).toHaveValue(
      '/bin/bash'
    )
  }
}
export const MissingShell: Story = {
  render: terminal('invalid-shell'),
  async play({ canvas, userEvent }) {
    const executable = canvas.getByRole<HTMLInputElement>('textbox', {
      name: 'Custom shell executable'
    })
    await expect(executable).toHaveValue('/fixture/missing-shell')
    await userEvent.click(executable)
    await userEvent.tab()
    const warning = await canvas.findByRole('alert')
    await expect(warning).toBeVisible()
    await expect(warning).toHaveTextContent(
      'Shell not found: /fixture/missing-shell. Switch to System shell or choose an executable on this host.'
    )
    // An empty setting switches to System shell and unmounts the custom input.
    await userEvent.click(executable)
    executable.setSelectionRange(1, executable.value.length)
    await userEvent.keyboard('bin/bash')
    await userEvent.tab()
    await waitFor(async () => {
      const current = canvas.getByRole('textbox', { name: 'Custom shell executable' })
      await expect(current).toHaveValue('/bin/bash')
      await expect(current).toHaveAttribute('aria-invalid', 'false')
      await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
    })
  }
}
export const SessionInventoryLoading: Story = {
  render: terminal('loading-sessions'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Loading…')).toBeVisible()
  }
}
export const SessionInventory: Story = {
  render: terminal('sessions'),
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('fixture-terminal')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Kill session fixture-terminal' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Kill this session?'
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Kill session' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(await canvas.findByText('No sessions.')).toBeVisible()
  }
}
export const TerminalPermissionWarning: Story = {
  render: terminal('permission'),
  async play({ canvas }) {
    await expect(
      await canvas.findByText('macOS permission grants aren’t reaching terminals')
    ).toBeVisible()
  }
}
export const QuickCommands: Story = {
  render: terminal('commands'),
  async play({ canvas, userEvent }) {
    const search = canvas.getByRole('textbox', { name: 'Search commands' })
    await expect(canvas.getByText('Lint changed files')).toBeVisible()
    await userEvent.type(search, 'lintx')
    await expect(canvas.getByText('No commands match this search.')).toBeVisible()
    await userEvent.clear(search)
    await expect(canvas.getByText('Lint changed files')).toBeVisible()
  }
}
export const NoQuickCommands: Story = {
  render: terminal('empty-commands'),
  async play({ canvas }) {
    await expect(canvas.getByText('No quick commands saved.')).toBeVisible()
  }
}
export const AddQuickCommand: Story = {
  render: terminal('add-command'),
  async play({ canvas, canvasElement, userEvent }) {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Add Quick Command'
    })
    await waitFor(() => expect(dialog).toBeVisible())
    const fields = within(dialog)
    await userEvent.type(fields.getByPlaceholderText('Start dev server'), 'Check formatting')
    await userEvent.type(fields.getByRole('textbox', { name: 'Command' }), 'pnpm format:check')
    await userEvent.click(fields.getByTitle(`Save (${getScreenSubmitShortcutLabel()})`))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(await canvas.findByText('Check formatting')).toBeVisible()
  }
}
