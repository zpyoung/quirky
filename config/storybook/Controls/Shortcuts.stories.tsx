import { useCallback, useEffect, useState, type ComponentProps } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { ButtonKeyHint } from '@/components/ButtonKeyHint'
import { ShortcutKeyCombo } from '@/components/ShortcutKeyCombo'
import {
  useConfirmationDialog,
  type ConfirmationDialogOptions
} from '@/components/confirmation-dialog-context'
import { Button } from '@/components/ui/button'

const meta = {
  title: 'Controls/Shortcuts',
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="p-6">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

function isMac(): boolean {
  return navigator.userAgent.includes('Mac')
}

export const ShortcutChips: Story = {
  render: () => (
    <div className="flex items-center gap-3 text-sm">
      <span>Quick open</span>
      <ShortcutKeyCombo keys={[isMac() ? '⌘' : 'Ctrl', 'P']} />
    </div>
  ),
  async play({ canvas }) {
    await expect(canvas.getByText(isMac() ? '⌘' : 'Ctrl')).toBeVisible()
    await expect(canvas.getByText('P')).toBeVisible()
    await (isMac()
      ? expect(canvas.queryByText('+')).not.toBeInTheDocument()
      : expect(canvas.getByText('+')).toBeVisible())
  }
}

export const DoubleTap: Story = {
  render: () => (
    <div className="flex items-center gap-3 text-sm">
      <span>Open command palette</span>
      <ShortcutKeyCombo keys={isMac() ? ['⇧', '⇧'] : ['Shift', 'Shift']} doubleTap />
    </div>
  ),
  async play({ canvas }) {
    const key = isMac() ? '⇧' : 'Shift'
    const gesture = canvas.getByTitle(`Double-tap ${key}`)
    await expect(gesture).toBeVisible()
    await expect(within(gesture).getAllByText(key)).toHaveLength(2)
    await expect(within(gesture).queryByText('+')).not.toBeInTheDocument()
  }
}

function SubmitButton({ modified = false }: { modified?: boolean }) {
  const [submitted, setSubmitted] = useState(false)
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        setSubmitted(true)
      }}
    >
      <Button type="submit" size="sm">
        Create worktree
        <ButtonKeyHint modifierLabel={modified ? (isMac() ? '⌘' : 'Ctrl') : undefined} />
      </Button>
      {submitted && (
        <p role="status" className="text-sm">
          Worktree request confirmed
        </p>
      )}
    </form>
  )
}

export const EnterButtonHint: Story = {
  render: () => <SubmitButton />,
  async play({ canvas, userEvent }) {
    const button = canvas.getByRole('button', { name: 'Create worktree' })
    await expect(button.querySelector('svg')).toBeVisible()
    await userEvent.tab()
    await expect(button).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByRole('status')).toHaveTextContent('Worktree request confirmed')
  }
}

export const ModifiedEnterButtonHint: Story = {
  render: () => <SubmitButton modified />,
  async play({ canvas }) {
    const button = canvas.getByRole('button', { name: 'Create worktree' })
    await expect(within(button).getByText(isMac() ? '⌘' : 'Ctrl')).toBeVisible()
    await expect(button.querySelector('svg')).toBeVisible()
  }
}

const closePrompt = {
  title: 'Close terminal?',
  description: 'Closing the terminal stops its running processes.',
  confirmLabel: 'Close terminal',
  cancelLabel: 'Keep open',
  confirmVariant: 'destructive',
  compact: true,
  ignoresOpeningGesture: true
} satisfies ConfirmationDialogOptions

const renamePrompt = {
  title: 'Rename worktree',
  description: 'Enter a new display name for this worktree.',
  confirmLabel: 'Rename',
  cancelLabel: 'Cancel'
} satisfies ConfirmationDialogOptions

const noticePrompt = {
  title: 'Worktree is unavailable',
  description: 'Reconnect its host before trying again.',
  confirmLabel: 'Got it',
  acknowledgeOnly: true,
  initialFocus: 'confirm'
} satisfies ConfirmationDialogOptions

function ConfirmationExample({
  kind,
  openOnMount
}: {
  kind: 'close' | 'rename' | 'notice'
  openOnMount: boolean
}) {
  const confirm = useConfirmationDialog()
  const [outcome, setOutcome] = useState('')
  const show = useCallback(
    async (signal?: AbortSignal) => {
      let name: string | undefined
      let options: ConfirmationDialogOptions = kind === 'close' ? closePrompt : noticePrompt
      if (kind === 'rename') {
        options = {
          ...renamePrompt,
          fields: {
            inputs: [{ id: 'name', label: 'Worktree name', defaultValue: 'Draft' }],
            onConfirmed: (values) => {
              name = values.name
            }
          }
        }
      }
      const accepted = await confirm({ ...options, signal })
      if (!signal?.aborted) {
        setOutcome(accepted ? (name ? `Renamed to ${name}` : 'Confirmed') : 'Cancelled')
      }
    },
    [confirm, kind]
  )

  useEffect(() => {
    if (!openOnMount) {
      return
    }
    const controller = new AbortController()
    void show(controller.signal)
    return () => controller.abort()
  }, [openOnMount, show])

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" onClick={() => void show()}>
        Open prompt
      </Button>
      {outcome && (
        <p role="status" className="text-sm">
          {outcome}
        </p>
      )}
    </div>
  )
}

function confirmation(kind: ComponentProps<typeof ConfirmationExample>['kind']): Story {
  return {
    // Docs renders all three examples together; only the selected Canvas prompt opens on mount.
    parameters: { docs: { story: { inline: true } } },
    render: (_, { viewMode }) => (
      <ConfirmationExample kind={kind} openOnMount={viewMode !== 'docs'} />
    )
  }
}

export const DestructiveConfirmation: Story = {
  ...confirmation('close'),
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = () => within(body.getByRole('dialog', { name: 'Close terminal?' }))
    await waitFor(() =>
      expect(dialog().getByText('Closing the terminal stops its running processes.')).toBeVisible()
    )
    await userEvent.click(dialog().getByRole('button', { name: 'Keep open' }))
    await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument())
    await expect(await canvas.findByRole('status')).toHaveTextContent('Cancelled')
    await userEvent.click(canvas.getByRole('button', { name: 'Open prompt' }))
    const close = () => dialog().getByRole('button', { name: 'Close terminal' })
    await waitFor(() => expect(close()).toBeVisible())
    await userEvent.click(close())
    await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument())
    await expect(await canvas.findByRole('status')).toHaveTextContent('Confirmed')
  }
}

export const ConfirmationWithField: Story = {
  ...confirmation('rename'),
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const field = () =>
      within(body.getByRole('dialog', { name: 'Rename worktree' })).getByRole('textbox', {
        name: 'Worktree name'
      })
    await waitFor(() => expect(field()).toBeVisible())
    const initialField = field()
    await userEvent.clear(initialField)
    await userEvent.type(initialField, 'Discarded')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument())
    await userEvent.click(canvas.getByRole('button', { name: 'Open prompt' }))
    await waitFor(() => expect(field()).toBeVisible())
    const resetField = field()
    await expect(resetField).toHaveValue('Draft')
    await userEvent.clear(resetField)
    await userEvent.type(resetField, 'Release notes{Enter}')
    await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument())
    await expect(await canvas.findByRole('status')).toHaveTextContent('Renamed to Release notes')
  }
}

export const AcknowledgeNotice: Story = {
  ...confirmation('notice'),
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = () => within(body.getByRole('dialog', { name: 'Worktree is unavailable' }))
    await waitFor(() =>
      expect(dialog().getByText('Reconnect its host before trying again.')).toBeVisible()
    )
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Got it' })).toHaveFocus())
    await expect(dialog().queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
  }
}
