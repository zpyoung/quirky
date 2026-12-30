import { useMemo, useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { ChatTranscript } from '@/components/chat/ChatTranscript'
import { ChatTurnList } from '@/components/chat/turn/ChatTurnList'
import { ChatTurnEnvContext } from '@/components/chat/turn/chat-turn-env'
import { storyEnvironment } from '../environment'
import {
  chatTurn,
  chatTurnEnvironment,
  partialReply,
  promptText,
  prose,
  replyText
} from './chat-data'

type Scenario = 'complete' | 'empty' | 'streaming' | 'stopped' | 'older' | 'loading' | 'failed'

const olderPrompt = 'Show me where the workspace picker opens.'

function ConversationExample({ scenario, subject }: { scenario: Scenario; subject: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const [startedAt] = useState(Date.now)
  const [stopped, setStopped] = useState(scenario === 'stopped')
  const environment = useMemo(
    () => ({ ...chatTurnEnvironment, stopTurn: () => setStopped(true) }),
    []
  )
  const [older, setOlder] = useState(false)
  const live = scenario === 'streaming' && !stopped
  const hasPartial = live || stopped
  const turn = chatTurn({
    text: subject,
    ...(hasPartial
      ? {
          blocks: [prose(partialReply, live)],
          end: live ? null : { state: 'stopped' },
          startedAt
        }
      : {})
  })
  const turns =
    scenario === 'empty' || scenario === 'failed'
      ? []
      : older
        ? [
            chatTurn({
              key: 'opening',
              text: olderPrompt,
              blocks: [prose('Open it with the workspace shortcut.')]
            }),
            turn
          ]
        : [turn]

  return (
    <div
      data-chat-view=""
      className="relative isolate flex h-[30rem] min-h-0 min-w-0 flex-col overflow-hidden bg-chat-canvas text-chat-foreground"
    >
      <ChatTurnEnvContext.Provider value={environment}>
        <ChatTranscript
          scroller={scroller}
          column={column}
          onScroll={() => {}}
          hasOlder={!older && (scenario === 'older' || scenario === 'loading')}
          loadingOlder={scenario === 'loading'}
          onLoadOlder={() => setOlder(true)}
          failed={scenario === 'failed'}
        >
          <ChatTurnList turns={turns} isWorking={live} />
        </ChatTranscript>
      </ChatTurnEnvContext.Provider>
    </div>
  )
}

const meta = {
  title: 'Chat/Conversation',
  component: ConversationExample,
  args: { scenario: 'complete', subject: promptText },
  render: (args, { globals }) => {
    const { content } = storyEnvironment(globals)
    const subject =
      content === 'unicode'
        ? 'ワークスペース選択画面でキーボード操作を確認してください。'
        : content === 'longPaths'
          ? 'Check keyboard navigation in apps/desktop/src/workspaces/picker/keyboard-navigation.ts.'
          : args.subject
    return <ConversationExample key={args.scenario} {...args} subject={subject} />
  }
} satisfies Meta<typeof ConversationExample>

export default meta
type Story = StoryObj<typeof meta>

export const Complete: Story = {
  async play({ canvas }) {
    await expect(await canvas.findByText(replyText)).toBeVisible()
    await expect(canvas.getByRole('region', { name: 'Turn 1' })).toBeVisible()
  }
}

export const Empty: Story = {
  args: { scenario: 'empty' },
  async play({ canvas }) {
    await expect(canvas.getByRole('log', { name: 'Chat' })).toBeInTheDocument()
    await expect(canvas.queryByRole('region', { name: 'Turn 1' })).not.toBeInTheDocument()
  }
}

export const Streaming: Story = {
  args: { scenario: 'streaming' },
  async play({ canvas, userEvent }) {
    const stop = canvas.getByRole('button', { name: 'Stop' })
    await expect(await canvas.findByText(partialReply)).toBeVisible()
    await expect(canvas.getByText(/Working ·/)).toBeVisible()
    await userEvent.click(stop)
    await expect(canvas.getByText('Stopped')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  }
}

export const Stopped: Story = {
  args: { scenario: 'stopped' },
  async play({ canvas }) {
    await expect(await canvas.findByText(partialReply)).toBeVisible()
    await expect(canvas.getByText('Stopped')).toBeVisible()
  }
}

export const OlderMessages: Story = {
  args: { scenario: 'older' },
  async play({ canvas, userEvent }) {
    await expect(canvas.queryByText(olderPrompt)).not.toBeInTheDocument()
    const load = canvas.getByRole('button', { name: 'Load older messages' })
    load.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText(olderPrompt)).toBeVisible()
    await expect(canvas.getByRole('region', { name: 'Turn 2' })).toBeVisible()
  }
}

export const LoadingHistory: Story = {
  args: { scenario: 'loading' },
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Loading older messages' })).toBeDisabled()
    await expect(await canvas.findByText(replyText)).toBeVisible()
  }
}

export const LoadFailed: Story = {
  args: { scenario: 'failed' },
  async play({ canvas }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent('Could not load this chat.')
  }
}
