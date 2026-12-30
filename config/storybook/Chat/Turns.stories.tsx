import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { ChatMediaButton, ChatMediaGalleryProvider } from '@/components/chat/ChatMediaGallery'
import { ChatTranscript } from '@/components/chat/ChatTranscript'
import { AgentsCard } from '@/components/chat/cards/AgentsCard'
import { Composer } from '@/components/chat/composer/Composer'
import type { RenderItemOf } from '@/components/chat/chat-turns'
import {
  ChatMediaGalleryContext,
  type ChatMediaEntry
} from '@/components/chat/chat-media-gallery-context'
import { ChatTurnList } from '@/components/chat/turn/ChatTurnList'
import { OpenPointRow } from '@/components/chat/turn/OpenPointRow'
import { PeerCardRow } from '@/components/chat/turn/PeerCardRow'
import { ChatTurnEnvContext, type ConsultTurnEnv } from '@/components/chat/turn/chat-turn-env'
import {
  deleteNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import { foldStructuredAgentSubagentRoster } from '../../../src/shared/structured-agent-session-subagent-roster'
import {
  chatTime,
  chatTurn,
  chatTurnEnvironment,
  journalItem,
  peerCard,
  pickerImage,
  promptText,
  prose,
  replyText
} from './chat-data'

type Scenario =
  | 'agents'
  | 'agents-settled'
  | 'consult'
  | 'consult-running'
  | 'consult-failed'
  | 'media'
  | 'media-failed'
  | 'rewind'
  | 'rewind-blocked'

const disabledRewindReason = 'Stop the current turn before rewinding.'
const firstImage = 'Picker, before focus restoration'
const secondImage = 'Picker, after focus restoration'
const unavailable = async () => false

function SubagentsExample({ settled }: { settled: boolean }) {
  const [startedAt] = useState(Date.now)
  const agents = journalItem<'message'>('picker-roster', {
    kind: 'message',
    role: 'assistant',
    blocks: [
      {
        type: 'subagent-group',
        groupId: 'picker-review',
        agents: [
          {
            id: 'keyboard',
            label: 'Keyboard coverage',
            state: 'completed',
            tokens: 1100,
            startedAt: startedAt - 2400,
            settledAt: startedAt
          },
          {
            id: 'focus',
            label: 'Focus restoration',
            state: settled ? 'failed' : 'working',
            startedAt,
            ...(settled ? { settledAt: startedAt + 1200 } : {})
          }
        ]
      }
    ]
  })
  const roster = foldStructuredAgentSubagentRoster(new Map(), [agents])
  return <AgentsCard roster={roster} agentIds={['keyboard', 'focus']} />
}

function ConsultExample({ initial }: { initial: 'running' | 'replied' | 'failed' }) {
  const [state, setState] = useState(initial)
  const [closed, setClosed] = useState(false)
  const [sessionOpen, setSessionOpen] = useState(false)
  const [openPoint, setOpenPoint] = useState<RenderItemOf<'open-point'>['body'] | null>(null)
  const [item] = useState(() => peerCard(initial))
  const [startedAt] = useState(Date.now)
  const peerName = item.body.peer.name
  const environment = useMemo(() => {
    const consult: ConsultTurnEnv = {
      actions: {
        ownerSend: unavailable,
        debateStart: unavailable,
        retry: async () => {
          setState('replied')
          return true
        },
        stopPeer: async () => {
          setClosed(true)
          return true
        },
        startFresh: async () => {
          setSessionOpen(false)
          return true
        },
        markOpen: async (peerCardItemId, text) => {
          setOpenPoint({
            kind: 'open-point',
            openPointId: 'focus-order',
            peerName,
            text: text ?? 'When should the picker restore focus?',
            source: 'owner',
            sourceItemId: peerCardItemId,
            state: 'open',
            resolvedAt: null,
            deliveredToLead: false
          })
          return true
        },
        resolve: async (_id, resolution) => {
          setOpenPoint((point) => point && { ...point, state: resolution, resolvedAt: chatTime })
          return true
        },
        continueToLead: unavailable,
        debateControl: unavailable,
        destinations: async () => [],
        exportDebate: async () => null
      },
      openPeerSession: () => setSessionOpen(true),
      exportDraftFor: ({ topic }) => ({ title: topic, context: topic, summary: '', openPoints: '' })
    }
    return { ...chatTurnEnvironment, consult }
  }, [peerName])
  const current = state === initial ? item : peerCard(state)
  return (
    <ChatTurnEnvContext.Provider value={environment}>
      <PeerCardRow
        item={{
          ...current,
          body: closed
            ? {
                ...current.body,
                state: 'incomplete',
                activity: null,
                finishedAt: startedAt,
                failure: { reason: 'stopped', detail: '', resetsAt: null }
              }
            : { ...current.body, startedAt }
        }}
        continueToLead={false}
      />
      {openPoint ? (
        <OpenPointRow item={journalItem<'open-point'>('focus-order', openPoint)} />
      ) : null}
      {sessionOpen ? (
        <ChatTurnList
          turns={[
            chatTurn({
              key: 'peer',
              text: current.body.brief,
              blocks: current.body.reply ? [prose(current.body.reply)] : [],
              ...(state === 'running' && !closed ? { end: null, startedAt } : {})
            })
          ]}
          isWorking={state === 'running' && !closed}
        />
      ) : null}
    </ChatTurnEnvContext.Provider>
  )
}

function FailingMediaButton({ entry }: { entry: ChatMediaEntry }) {
  const gallery = useContext(ChatMediaGalleryContext)
  const wrapper = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const button = wrapper.current?.querySelector('button')
    if (button) {
      gallery?.open(button, entry)
    }
  }, [entry, gallery])
  return (
    <span ref={wrapper}>
      <ChatMediaButton entry={entry} />
    </span>
  )
}

function MediaExample({ failsFirst }: { failsFirst: boolean }) {
  const attempts = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const [before] = useState<ChatMediaEntry>(() => ({
    name: firstImage,
    image: true,
    resolveImage: async () => {
      if (failsFirst && attempts.current++ === 0) {
        throw new Error('Preview unavailable')
      }
      return pickerImage('#d6e2f8', '#8560ce')
    }
  }))
  return (
    <ChatMediaGalleryProvider>
      <ChatTranscript
        scroller={scroller}
        column={column}
        onScroll={() => {}}
        hasOlder={false}
        loadingOlder={false}
        onLoadOlder={() => {}}
        failed={false}
      >
        <div className="flex flex-wrap gap-2">
          {failsFirst ? <FailingMediaButton entry={before} /> : <ChatMediaButton entry={before} />}
          <ChatMediaButton
            entry={{
              name: secondImage,
              image: true,
              resolveImage: async () => pickerImage('#cbebdf', '#246b5b')
            }}
          />
        </div>
      </ChatTranscript>
    </ChatMediaGalleryProvider>
  )
}

function RewindExample({ blocked }: { blocked: boolean }) {
  const [turns, setTurns] = useState(() => [chatTurn()])
  const scope = `storybook-chat-rewind:${useId()}`
  useEffect(() => () => deleteNativeChatComposerDraft(scope), [scope])
  const original = turns[0]?.user
  const environment = useMemo<typeof chatTurnEnvironment>(
    () => ({
      ...chatTurnEnvironment,
      rewind: {
        disabledReason: blocked ? disabledRewindReason : null,
        eligibleItemIds: new Set(original ? [original.itemId] : []),
        request: async (itemId, confirm) => {
          if (!original || itemId !== original.itemId || original.body.kind !== 'message') {
            return
          }
          if (
            await confirm({
              title: 'Rewind to here?',
              description:
                'Discard this message and everything after it? The message returns to the composer so you can edit and resend it. File changes on disk are kept.',
              confirmLabel: 'Rewind',
              cancelLabel: 'Cancel',
              confirmVariant: 'destructive',
              cancelVariant: 'ghost'
            })
          ) {
            const text = original.body.blocks
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('\n\n')
            updateNativeChatComposerDraft(scope, { text }, 'immediate')
            setTurns([])
          }
        }
      }
    }),
    [blocked, original, scope]
  )
  return (
    <>
      <ChatTurnEnvContext.Provider value={environment}>
        <ChatTurnList turns={turns} isWorking={false} />
      </ChatTurnEnvContext.Provider>
      <Composer
        mode="chat"
        draftScopeKey={scope}
        agentLabel="Codex"
        onSubmit={(text) => {
          setTurns((current) => [
            ...current,
            chatTurn({ key: `follow-up-${current.length}`, text, blocks: [] })
          ])
          return true
        }}
      />
    </>
  )
}

function TurnExample({ scenario }: { scenario: Scenario }) {
  return (
    <div
      data-chat-view=""
      className="relative isolate mx-auto flex min-h-48 max-w-3xl flex-col gap-4 bg-chat-canvas p-4 text-chat-foreground"
    >
      {scenario === 'agents' || scenario === 'agents-settled' ? (
        <SubagentsExample settled={scenario === 'agents-settled'} />
      ) : scenario === 'media' || scenario === 'media-failed' ? (
        <MediaExample failsFirst={scenario === 'media-failed'} />
      ) : scenario === 'rewind' || scenario === 'rewind-blocked' ? (
        <RewindExample blocked={scenario === 'rewind-blocked'} />
      ) : (
        <ConsultExample
          initial={
            scenario === 'consult'
              ? 'replied'
              : scenario === 'consult-running'
                ? 'running'
                : 'failed'
          }
        />
      )}
    </div>
  )
}

const meta = {
  title: 'Chat/Turns',
  component: TurnExample,
  args: { scenario: 'agents' },
  render: (args) => <TurnExample key={args.scenario} {...args} />
} satisfies Meta<typeof TurnExample>

export default meta
type Story = StoryObj<typeof meta>

export const SubagentsWorking: Story = {
  async play({ canvas, userEvent }) {
    const group = canvas.getByRole('button', { name: /Kicked off 2 subagents/ })
    await expect(group).toHaveAccessibleName(/1 working/)
    group.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText('Keyboard coverage')).toBeVisible()
    await expect(canvas.getByText('Focus restoration')).toBeVisible()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.queryByText('Focus restoration')).not.toBeInTheDocument()
  }
}

export const SubagentsSettled: Story = {
  args: { scenario: 'agents-settled' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: /Ran 2 subagents/ }))
    await expect(canvas.getByText('Focus restoration')).toBeVisible()
    await expect(canvas.getByText(/^failed · 1s$/)).toBeVisible()
  }
}

export const ConsultReply: Story = {
  args: { scenario: 'consult' },
  async play({ canvas, userEvent }) {
    await expect(
      await canvas.findByText('Restore focus before removing the picker from the document.')
    ).toBeVisible()
    await expect(canvas.getByText('asked by you')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Mark open' }))
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Open point' }),
      'Should Escape restore focus?'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Mark open' }))
    const point = within(await canvas.findByRole('group', { name: 'Open point' }))
    await expect(point.getByText('Should Escape restore focus?')).toBeVisible()
    await userEvent.click(point.getByRole('button', { name: 'Side with Accessibility reviewer' }))
    await expect(canvas.getByText('Resolved: you sided with Accessibility reviewer')).toBeVisible()
  }
}

export const ConsultRunning: Story = {
  args: { scenario: 'consult-running' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Reading the keyboard handler')
    await userEvent.click(canvas.getByRole('button', { name: 'Stop' }))
    await expect(canvas.getByText('Incomplete: you stopped it')).toBeVisible()
  }
}

export const ConsultFailed: Story = {
  args: { scenario: 'consult-failed' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent(
      'The reviewer did not answer in time.'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(
      await canvas.findByText('Restore focus before removing the picker from the document.')
    ).toBeVisible()
  }
}

export const MediaGallery: Story = {
  args: { scenario: 'media' },
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const opener = canvas.getByRole('button', { name: `Preview ${firstImage}` })
    await userEvent.click(opener)
    const dialog = await body.findByRole('dialog', { name: firstImage })
    await waitFor(() => expect(within(dialog).getByRole('img', { name: firstImage })).toBeVisible())
    await userEvent.keyboard('{ArrowRight}')
    await waitFor(() => expect(body.getByRole('img', { name: secondImage })).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeVisible())
    await waitFor(() => expect(opener).toHaveFocus())
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(body.getByRole('img', { name: firstImage })).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(body.queryByRole('dialog', { name: firstImage })).not.toBeInTheDocument()
    )
  }
}

export const MediaRetry: Story = {
  args: { scenario: 'media-failed' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: firstImage })
    const preview = within(dialog)
    await waitFor(async () => {
      const alert = preview.getByRole('alert')
      await expect(alert).toBeVisible()
      await expect(alert).toHaveTextContent(`Could not load ${firstImage}.`)
    })
    // The pan/zoom canvas captures pointer gestures; activate its fallback button by keyboard.
    preview.getByRole('button', { name: 'Retry' }).focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(preview.getByRole('img', { name: firstImage })).toBeVisible())
    await userEvent.click(preview.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const RewindAvailable: Story = {
  args: { scenario: 'rewind' },
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const rewind = canvas.getByRole('button', { name: 'Rewind to here' })
    rewind.focus()
    await userEvent.keyboard('{Enter}')
    const dialog = await body.findByRole('dialog', { name: 'Rewind to here?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(dialog).not.toBeVisible())
    await expect(await canvas.findByText(replyText)).toBeVisible()
    rewind.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(
      within(await body.findByRole('dialog', { name: 'Rewind to here?' })).getByRole('button', {
        name: 'Rewind'
      })
    )
    await waitFor(() =>
      expect(canvas.getByRole('textbox', { name: 'Message' })).toHaveTextContent(promptText)
    )
    await expect(canvas.queryByText(replyText)).not.toBeInTheDocument()
  }
}

export const RewindBlocked: Story = {
  args: { scenario: 'rewind-blocked' },
  async play({ canvas }) {
    const rewind = canvas.getByRole('button', { name: 'Rewind to here' })
    await expect(rewind).toHaveAttribute('aria-disabled', 'true')
    await expect(rewind).toHaveAccessibleDescription(disabledRewindReason)
  }
}
