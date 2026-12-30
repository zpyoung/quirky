import type { Meta, StoryObj } from '@storybook/react-vite'
import { useRef, useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import { TabBarQuickCommandsMenu } from '@/components/tab-bar/TabBarQuickCommandsMenu'
import { TerminalQuickCommandDialog } from '@/components/terminal-quick-commands/TerminalQuickCommandDialog'
import {
  getHostedTerminalQuickCommandKey,
  type HostedTerminalQuickCommand
} from '@/hooks/use-terminal-quick-command-hosts'
import type { TerminalQuickCommand } from '../../../src/shared/terminal-quick-command-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import { commandHosts, globalCommands, repoCommands } from './terminal-data'

type CommandState =
  | 'available'
  | 'empty'
  | 'loading'
  | 'unavailable'
  | 'add'
  | 'edit'
  | 'save-refused'

type EditDraft = { mode: 'add' | 'edit'; command: TerminalQuickCommand }

const newCommand: TerminalQuickCommand = {
  id: 'storybook-next-command',
  label: '',
  command: '',
  appendEnter: true
}

function TerminalCommandExample({ state }: { state: CommandState }) {
  const populated = state !== 'empty' && state !== 'loading' && state !== 'unavailable'
  const [commands, setCommands] = useState(() =>
    populated ? [...repoCommands, ...globalCommands] : []
  )
  const [recent, setRecent] = useState<string | null>(populated ? repoCommands[0].key : null)
  const [draft, setDraft] = useState<EditDraft | null>(() => {
    if (state === 'add') {
      return { mode: 'add', command: newCommand }
    }
    if (state === 'edit' || state === 'save-refused') {
      return { mode: 'edit', command: globalCommands[0].command }
    }
    return null
  })
  const [refuseNextSave, setRefuseNextSave] = useState(state === 'save-refused')
  const nextCommand = useRef(0)

  function saveCommand(command: TerminalQuickCommand): boolean {
    if (refuseNextSave) {
      setRefuseNextSave(false)
      return false
    }
    const entry: HostedTerminalQuickCommand = {
      command,
      hostId: LOCAL_EXECUTION_HOST_ID,
      hostLabel: commandHosts[0].label,
      key: getHostedTerminalQuickCommandKey(LOCAL_EXECUTION_HOST_ID, command.id)
    }
    setCommands((current) =>
      current.some(({ key }) => key === entry.key)
        ? current.map((item) => (item.key === entry.key ? entry : item))
        : [...current, entry]
    )
    setRecent(entry.key)
    return true
  }

  return (
    <div className="@container/tab-strip flex w-full max-w-3xl border-b border-border bg-card px-3 py-1">
      <TabBarQuickCommandsMenu
        isFocused
        repoCommands={commands.filter(({ command }) => command.scope?.type === 'repo')}
        globalCommands={commands.filter(({ command }) => command.scope?.type !== 'repo')}
        mostRecent={commands.find(({ key }) => key === recent) ?? null}
        addHosts={commandHosts}
        hostLoadFailed={state === 'unavailable'}
        hostOwnershipPending={state === 'loading' || state === 'unavailable'}
        onAddCommand={() =>
          setDraft({
            mode: 'add',
            command: { ...newCommand, id: `${newCommand.id}-${++nextCommand.current}` }
          })
        }
        onDeleteCommand={({ key }) =>
          setCommands((current) => current.filter((entry) => entry.key !== key))
        }
        onEditCommand={({ command }) => setDraft({ mode: 'edit', command })}
        onMenuOpen={() => {}}
        onRunCommand={({ key }) => setRecent(key)}
      />
      {draft && (
        <TerminalQuickCommandDialog
          open
          mode={draft.mode}
          command={draft.command}
          onOpenChange={(open) => {
            if (!open) {
              setDraft(null)
            }
          }}
          onSave={saveCommand}
        />
      )}
    </div>
  )
}

const meta = {
  title: 'Tools/Terminal Commands',
  tags: ['autodocs'],
  args: { state: 'available' },
  render: ({ state }) => (
    <main className="min-h-96 p-4">
      <TerminalCommandExample key={state} state={state} />
    </main>
  )
} satisfies Meta<{ state: CommandState }>

export default meta
type Story = StoryObj<typeof meta>

export const SavedCommands: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const more = canvas.getByRole('button', { name: 'More quick commands' })
    await expect(canvas.getByRole('button', { name: 'Run quick command: Run tests' })).toBeVisible()
    await userEvent.click(more)
    await waitFor(() => expect(body.getByPlaceholderText('Search quick commands...')).toBeVisible())
    const input = body.getByPlaceholderText('Search quick commands...')
    await userEvent.type(input, 'no match here')
    await waitFor(() => expect(body.getByText('No commands match')).toBeVisible())
    await userEvent.clear(input)
    await userEvent.type(input, 'Git status')
    await userEvent.keyboard('{Enter}')
    await expect(
      canvas.getByRole('button', { name: 'Run quick command: Git status' })
    ).toBeVisible()
    await waitFor(() => expect(input).not.toBeInTheDocument())
    await userEvent.click(more)
    const reopenedInput = await body.findByPlaceholderText('Search quick commands...')
    await expect(reopenedInput).toHaveValue('')
    await waitFor(() => expect(reopenedInput).toHaveFocus())
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(body.queryByPlaceholderText('Search quick commands...')).not.toBeInTheDocument()
    )
  }
}

export const Empty: Story = {
  args: { state: 'empty' },
  async play({ canvas, canvasElement, userEvent }) {
    await expect(canvas.getByRole('button', { name: 'Run quick command' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: 'More quick commands' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('No commands')).toBeVisible())
  }
}

export const HostLoading: Story = {
  args: { state: 'loading' },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'More quick commands' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Loading host…')).toBeVisible())
  }
}

export const HostUnavailable: Story = {
  args: { state: 'unavailable' },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'More quick commands' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Host unavailable')).toBeVisible())
  }
}

export const AddCommand: Story = {
  args: { state: 'add' },
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByRole('dialog', { name: 'Add Quick Command' })).toBeVisible()
    )
    const dialog = body.getByRole('dialog', { name: 'Add Quick Command' })
    await expect(within(dialog).getByPlaceholderText('Start dev server')).toHaveValue('')
  }
}

export const EditCommand: Story = {
  args: { state: 'edit' },
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByRole('dialog', { name: 'Edit Quick Command' })).toBeVisible()
    )
    const dialog = body.getByRole('dialog', { name: 'Edit Quick Command' })
    await expect(within(dialog).getByPlaceholderText('Start dev server')).toHaveValue('Git status')
  }
}

export const SaveRefused: Story = {
  args: { state: 'save-refused' },
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialogName = { name: 'Edit Quick Command' }
    await waitFor(() => expect(body.getByRole('dialog', dialogName)).toBeVisible())
    const dialog = body.getByRole('dialog', dialogName)
    const label = within(dialog).getByPlaceholderText('Start dev server')
    await userEvent.clear(label)
    await userEvent.type(label, 'Working tree status')
    const save = within(dialog).getByRole('button', {
      name: /^Save ?(?:⌘ Enter|Ctrl\+Enter)$/
    })
    await userEvent.click(save)
    await waitFor(() => expect(save).toBeEnabled())
    await expect(label).toBeVisible()
    await expect(label).toHaveValue('Working tree status')
    await userEvent.click(save)
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() =>
      expect(
        canvas.getByRole('button', { name: 'Run quick command: Working tree status' })
      ).toBeVisible()
    )
  }
}
