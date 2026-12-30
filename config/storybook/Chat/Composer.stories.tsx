import { useEffect, useId, useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { Composer as ChatComposer } from '@/components/chat/composer/Composer'
import type { ComposerQueue, ComposerSubmit } from '@/components/chat/composer/composer-types'
import { ChatTurnList } from '@/components/chat/turn/ChatTurnList'
import { ChatTurnEnvContext } from '@/components/chat/turn/chat-turn-env'
import { deleteNativeChatComposerDraft } from '@/components/native-chat/native-chat-composer-draft-store'
import { chatTurn, chatTurnEnvironment } from './chat-data'

type Scenario =
  | 'idle'
  | 'working'
  | 'steering'
  | 'queued'
  | 'editing'
  | 'sending'
  | 'paused'
  | 'returned'
  | 'refuses'
  | 'permission'
  | 'disabled'

const followUp = 'Cover the Escape key as well.'
const keyboardPrompt = 'Check the focus ring.'

function ComposerExample({ scenario }: { scenario: Scenario }) {
  const scope = `storybook-chat-composer:${useId()}`
  const [working, setWorking] = useState(
    scenario === 'working' || scenario === 'steering' || scenario === 'queued'
  )
  const [cards, setCards] = useState<ComposerQueue['cards']>(() => {
    if (!['queued', 'paused', 'returned', 'editing', 'sending'].includes(scenario)) {
      return []
    }
    return [
      {
        messageId: 'follow-up',
        position: 0,
        text: followUp,
        state: scenario === 'returned' ? 'returned' : 'waiting',
        hold:
          scenario === 'returned'
            ? 'returned'
            : scenario === 'paused'
              ? 'queue-paused'
              : scenario === 'sending'
                ? 'sending'
                : 'turn',
        ...(scenario === 'returned'
          ? { returnedReason: 'The agent did not accept this message.' }
          : {})
      }
    ]
  })
  const [pause, setPause] = useState<ComposerQueue['pause']>(
    scenario === 'paused' ? { reason: 'failed' } : null
  )
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(
    scenario === 'editing' ? { id: 'follow-up', text: followUp } : null
  )
  const [sent, setSent] = useState<{ id: string; text: string; startedAt: number }[]>([])
  const nextId = useRef(1)
  const refused = useRef(false)
  useEffect(() => () => deleteNativeChatComposerDraft(scope), [scope])

  function deliver(id: string, text: string) {
    const startedAt = Date.now()
    setSent((messages) => [...messages, { id, text, startedAt }])
  }

  function remove(messageId: string) {
    setCards((current) => current.filter((card) => card.messageId !== messageId))
  }

  function steer(messageId: string) {
    const card = cards.find((item) => item.messageId === messageId)
    if (card) {
      deliver(messageId, card.text)
      remove(messageId)
    }
  }

  const queue: ComposerQueue = {
    cards,
    queueCapable: true,
    clearCapable: true,
    pause,
    resume: async () => {
      setPause(null)
      setCards((current) => current.map((card) => ({ ...card, hold: 'turn' })))
      return true
    },
    clear: async () => {
      setCards([])
      setPause(null)
      return true
    },
    queuePending: null,
    pending: () => null,
    steer: async (id) => steer(id),
    remove: async (id) => remove(id),
    editCapable: true,
    editor: editing
      ? {
          messageId: editing.id,
          text: editing.text,
          acquiring: false,
          saving: false,
          canSave: editing.text.trim() !== '',
          change: (text) => setEditing({ ...editing, text }),
          save: () => {
            setCards((current) =>
              current.map((card) =>
                card.messageId === editing.id ? { ...card, text: editing.text } : card
              )
            )
            setEditing(null)
          },
          cancel: () => setEditing(null)
        }
      : undefined,
    edit: async (id) => {
      const card = cards.find((candidate) => candidate.messageId === id)
      if (card) {
        setEditing({ id, text: card.text })
      }
    },
    steerFirst: () => {
      if (!cards[0]) {
        return false
      }
      steer(cards[0].messageId)
      return true
    }
  }
  const submit: ComposerSubmit = (text, _attachments, options) => {
    if (scenario === 'refuses' && !refused.current) {
      refused.current = true
      throw new Error('The session is reconnecting.')
    }
    const id = `message-${nextId.current++}`
    if (working && options?.intent !== 'steer') {
      setCards((current) => [
        ...current,
        { messageId: id, position: current.length, text, state: 'waiting', hold: 'turn' }
      ])
      return 'queued'
    }
    deliver(id, text)
    return true
  }

  return (
    <div className="mx-auto flex min-h-48 max-w-3xl flex-col justify-end bg-chat-canvas text-chat-foreground">
      {sent.length > 0 ? (
        <ChatTurnEnvContext.Provider value={chatTurnEnvironment}>
          <div className="px-4 py-3">
            <ChatTurnList
              turns={sent.map(({ id, text, startedAt }, index) =>
                chatTurn({
                  key: id,
                  text,
                  blocks: [],
                  startedAt,
                  ...(index === sent.length - 1 ? { end: null } : {})
                })
              )}
              isWorking
            />
          </div>
        </ChatTurnEnvContext.Provider>
      ) : null}
      <ChatComposer
        mode="chat"
        draftScopeKey={scope}
        agentLabel="Codex"
        working={working}
        canStop={working}
        sendKey={scenario === 'steering' ? 'mod-enter' : 'enter'}
        disabled={scenario === 'disabled'}
        {...(scenario === 'permission' ? { fixedPermissionLabel: 'Read-only tools' } : {})}
        queue={queue}
        onStop={() => setWorking(false)}
        onSubmit={submit}
      />
    </div>
  )
}

const meta = {
  title: 'Chat/Composer',
  component: ComposerExample,
  args: { scenario: 'idle' },
  render: (args) => <ComposerExample key={args.scenario} {...args} />
} satisfies Meta<typeof ComposerExample>

export default meta
type Story = StoryObj<typeof meta>

export const Ready: Story = {
  async play({ canvas, userEvent }) {
    const editor = canvas.getByRole('textbox', { name: 'Message' })
    const send = canvas.getByRole('button', { name: 'Send' })
    await expect(send).toBeDisabled()
    await userEvent.click(editor)
    await userEvent.keyboard(`${keyboardPrompt}{Enter}`)
    await expect(await canvas.findByText(keyboardPrompt)).toBeVisible()
    await expect(send).toBeDisabled()
    await expect(editor).not.toHaveTextContent(keyboardPrompt)
  }
}

export const QueueWhileWorking: Story = {
  args: { scenario: 'working' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('textbox', { name: 'Message' }))
    await userEvent.keyboard(`${followUp}{Enter}`)
    await expect(canvas.getByRole('list', { name: 'Queued messages' })).toHaveTextContent(followUp)
    await userEvent.keyboard('{Escape}')
    await expect(canvas.getByRole('button', { name: 'Send now' })).toBeVisible()
  }
}

export const SteerDraft: Story = {
  args: { scenario: 'steering' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('textbox', { name: 'Message' }))
    await userEvent.keyboard(`${keyboardPrompt}{Control>}{Shift>}{Enter}{/Shift}{/Control}`)
    await expect(await canvas.findByText(keyboardPrompt)).toBeVisible()
    await expect(canvas.queryByRole('list', { name: 'Queued messages' })).not.toBeInTheDocument()
  }
}

export const Queued: Story = {
  args: { scenario: 'queued' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('list', { name: 'Queued messages' })).toHaveTextContent(followUp)
    await userEvent.click(canvas.getByRole('button', { name: 'Steer now' }))
    await expect(canvas.getByRole('log')).toHaveTextContent(followUp)
    await expect(canvas.queryByRole('list', { name: 'Queued messages' })).not.toBeInTheDocument()
  }
}

export const QueueEditing: Story = {
  args: { scenario: 'editing' },
  async play({ canvas, userEvent }) {
    const editor = canvas.getByRole('textbox', { name: 'Edit queued message' })
    await expect(editor).toHaveValue(followUp)
    await userEvent.clear(editor)
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.type(editor, keyboardPrompt)
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }))
    await expect(canvas.getByRole('list', { name: 'Queued messages' })).toHaveTextContent(
      keyboardPrompt
    )
    await expect(
      canvas.queryByRole('textbox', { name: 'Edit queued message' })
    ).not.toBeInTheDocument()
  }
}

export const QueueSending: Story = {
  args: { scenario: 'sending' },
  async play({ canvas }) {
    await expect(canvas.getByText('Sending', { exact: true })).toBeVisible()
    await expect(
      canvas.queryByRole('button', { name: 'Delete queued message' })
    ).not.toBeInTheDocument()
  }
}

export const QueuePaused: Story = {
  args: { scenario: 'paused' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(/Paused after the turn failed/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Resume' }))
    await expect(canvas.queryByText(/Paused after the turn failed/)).not.toBeInTheDocument()
    await expect(canvas.getByRole('list', { name: 'Queued messages' })).toHaveTextContent(followUp)
  }
}

export const ReturnedMessage: Story = {
  args: { scenario: 'returned' },
  async play({ canvas }) {
    await expect(canvas.getByText('The agent did not accept this message.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Send now' })).toBeEnabled()
  }
}

export const RetrySend: Story = {
  args: { scenario: 'refuses' },
  async play({ canvas, userEvent }) {
    const editor = canvas.getByRole('textbox', { name: 'Message' })
    await userEvent.click(editor)
    await userEvent.keyboard(`${keyboardPrompt}{Enter}`)
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Could not send: The session is reconnecting.'
    )
    await expect(editor).toHaveTextContent(keyboardPrompt)
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByRole('log')).toHaveTextContent(keyboardPrompt)
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const FixedPermissions: Story = {
  args: { scenario: 'permission' },
  async play({ canvas }) {
    await expect(canvas.getByText('Read-only tools')).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Message' })).toHaveAttribute(
      'contenteditable',
      'true'
    )
  }
}

export const Disabled: Story = {
  args: { scenario: 'disabled' },
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Message' })).not.toHaveAttribute(
      'contenteditable',
      'true'
    )
    await expect(canvas.getByRole('button', { name: 'Send' })).toBeDisabled()
  }
}
