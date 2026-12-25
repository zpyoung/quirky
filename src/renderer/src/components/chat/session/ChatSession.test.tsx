// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import { resetStructuredAgentSessionReadOwnersForTests } from '../../native-chat/structured-agent-session-read-owner'
import {
  approvalRow,
  FAKE_HOST_CAPABILITIES,
  fakeHost,
  journalRow,
  replyRow,
  userRow
} from '../../native-chat/use-structured-agent-session-fake-host.test-support'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session-journal-types'
import { CHAT_WORKFLOW_CAPABILITY } from '../../../../../shared/plugins/chat-workflow'
import type { WorkflowSnapshot } from '../../../../../shared/rpc-contract/agent-session-workflow-params'
import type { ComposerProps } from '../composer/composer-types'
import { QueuedList } from '../composer/QueuedList'
import { ChatSession } from './ChatSession'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})
// The editor itself has its own tests; here only what the chat hands it is under test.
vi.mock('../composer/Composer', () => ({
  Composer: (props: ComposerProps) => (
    <div data-composer-mode="chat">
      <button type="button" onClick={() => void props.onSubmit('ship it', [])}>
        Send
      </button>
      <button
        type="button"
        onClick={() =>
          void props.onSubmit("Wait, don't start a second one", [], { intent: 'steer' })
        }
      >
        Steer draft
      </button>
      {props.onStop ? (
        <button type="button" onClick={props.onStop}>
          Stop
        </button>
      ) : null}
      {props.queue ? (
        <>
          <QueuedList queue={props.queue} working={props.working === true} />
          <button type="button" onClick={() => props.queue?.steerFirst()}>
            Steer first queued
          </button>
        </>
      ) : null}
    </div>
  )
}))

// An earlier turn's footer offers a Stop of its own; this is the composer's.
function composerStop(): HTMLElement | null {
  const composer = document.querySelector<HTMLElement>('[data-composer-mode]')
  return composer ? within(composer).queryByRole('button', { name: 'Stop' }) : null
}

async function findComposerStop(): Promise<HTMLElement> {
  return waitFor(() => {
    const stop = composerStop()
    expect(stop).not.toBeNull()
    return stop!
  })
}

let sessions = 0

function open(avatar = false): string {
  sessions += 1
  const sessionId = `session-${sessions}`
  render(
    <TooltipProvider>
      <ChatSession
        tabId="tab-1"
        sessionId={sessionId}
        target={{ kind: 'local' }}
        agent="codex"
        isVisible
        isFocusedGroup
        {...(avatar
          ? { avatar: { header: null, takeMessagePrefix: () => null, focusRequest: 0 } }
          : {})}
      />
    </TooltipProvider>
  )
  return sessionId
}

const RUNNING = { turnId: 'turn-1', state: 'running', userItemId: 'u1' } as const

const working = {
  items: [userRow('u1', 1, 'go'), journalRow('turn-1', 2, { kind: 'turn', ...RUNNING })],
  page: { working: true, latestTurn: { itemId: 'turn-1', observedAt: 1, turn: RUNNING } }
}

describe('ChatSession', () => {
  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    localStorage.clear()
  })

  it('draws the chat it reads: header, turns, composer and the root markers', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'the question'), replyRow('a1', 2, 'the answer')] })
    open()

    expect(await screen.findByText('the answer')).toBeInTheDocument()
    expect(screen.getByRole('log')).toHaveTextContent('the question')
    expect(screen.getByRole('heading', { name: /Codex/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    const root = document.querySelector('[data-native-chat-root="true"]')
    expect(root).toHaveAttribute('data-native-chat-working', 'false')
    expect(root?.querySelector('[data-chat-view]')).toBeInTheDocument()

    await waitFor(() => expect(fakeHost.subscribed()).toBe(true))
    act(() => fakeHost.batch([replyRow('a2', 3, 'a later word')]))
    expect(await screen.findByText('a later word')).toBeInTheDocument()
  })

  it('loads older messages on the button', async () => {
    const turns = Array.from({ length: 300 }, (_, index) =>
      journalRow(`t${index}`, index + 10, {
        kind: 'turn',
        turnId: `t${index}`,
        state: 'completed'
      })
    )
    fakeHost.start({
      items: [userRow('u2', 9, 'newer question'), ...turns],
      older: [userRow('u1', 1, 'older question')]
    })
    open()

    fireEvent.click(await screen.findByRole('button', { name: 'Load older messages' }))

    expect(await screen.findByText('older question')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load older messages' })).toBeNull()
    expect(fakeHost.calls('agentSession.history').at(-1)).toMatchObject({ direction: 'before' })
  })

  it('sends a message from the composer', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go')] })
    const sessionId = open()
    await screen.findByText('go')

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(fakeHost.calls('agentSession.send')).toHaveLength(1))
    const [sent] = fakeHost.calls('agentSession.send')
    expect(JSON.stringify(sent)).toContain('ship it')
    expect(JSON.stringify(sent)).toContain(sessionId)
  })

  it('queues a send while the agent works and lists the host’s cards', async () => {
    fakeHost.start(working)
    open()
    await findComposerStop()

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(fakeHost.calls('agentSession.send')).toHaveLength(1))
    expect(JSON.stringify(fakeHost.calls('agentSession.send')[0])).toContain('queue-if-active')

    await waitFor(() => expect(fakeHost.subscribed()).toBe(true))
    act(() =>
      fakeHost.batch([], {
        queuedMessages: [
          {
            messageId: 'q1',
            position: 1,
            state: 'waiting',
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'later on' }] }
          }
        ]
      })
    )
    expect(await screen.findByText('later on')).toBeInTheDocument()
  })

  it('delivers an avatar correction without asking the host to queue it', async () => {
    fakeHost.start(working)
    open(true)
    await findComposerStop()

    fireEvent.click(screen.getByRole('button', { name: 'Steer draft' }))

    await waitFor(() => expect(fakeHost.calls('agentSession.send')).toHaveLength(1))
    const [sent] = fakeHost.calls('agentSession.send')
    expect(sent?.delivery).toBeUndefined()
    expect(sent?.body).toMatchObject({
      blocks: [{ type: 'text', text: "Wait, don't start a second one" }]
    })
    expect(fakeHost.calls('agentSession.cancel')).toHaveLength(0)
  })

  it.each(['Steer now', 'Steer first queued'])(
    'delivers the avatar’s queued correction through %s',
    async (action) => {
      fakeHost.start({
        ...working,
        page: {
          ...working.page,
          queuedMessages: [
            {
              messageId: 'avatar-correction',
              position: 1,
              state: 'waiting',
              body: {
                kind: 'message',
                role: 'user',
                blocks: [{ type: 'text', text: "Wait, don't start a second one" }]
              }
            }
          ]
        },
        answer: (method) =>
          method === 'agentSession.queuedMessageSend' ? { ok: true, value: {} } : undefined
      })
      open(true)
      await findComposerStop()

      fireEvent.click(screen.getByRole('button', { name: action }))

      await waitFor(() => expect(fakeHost.calls('agentSession.queuedMessageSend')).toHaveLength(1))
      expect(fakeHost.calls('agentSession.queuedMessageSend')[0]).toMatchObject({
        messageId: 'avatar-correction',
        envelope: { expectedRuntimeFence: 3 }
      })
      expect(fakeHost.calls('agentSession.send')).toHaveLength(0)
      expect(fakeHost.calls('agentSession.respondToApproval')).toHaveLength(0)
    }
  )

  it('shows an unacknowledged correction after reopening and keeps Stop available', async () => {
    const submission: AgentJournalSubmission = {
      clientMessageId: 'correction',
      fence: 3,
      payloadFingerprint: 'correction',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 1_700_000_000_003,
      resolvedAt: null,
      handoverRecorded: true,
      handedOverAt: 1_700_000_000_004
    }
    fakeHost.start({
      items: [...working.items, userRow('quirky:correction', 3, 'Stop, I sent the wrong pick')],
      page: { ...working.page, submissions: [submission] }
    })
    open()

    const waiting = await screen.findByText(/Waiting for the agent to acknowledge this message/)
    expect(waiting).toHaveAttribute('role', 'status')
    expect(waiting).toHaveTextContent(
      'It may wait for the current command to finish. Use Stop to interrupt.'
    )
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(await findComposerStop())
    await waitFor(() => expect(fakeHost.calls('agentSession.cancel')).toHaveLength(1))

    await waitFor(() => expect(fakeHost.subscribed()).toBe(true))
    act(() =>
      fakeHost.batch([], {
        batch: {
          cursor: { epoch: 'epoch-1', sequence: 4 },
          items: [],
          removedItemIds: [],
          submissions: [
            {
              ...submission,
              dispatchState: 'accepted',
              providerItemId: 'provider-correction',
              resolvedAt: 1_700_000_000_005
            }
          ]
        }
      })
    )
    await waitFor(() =>
      expect(screen.queryByText(/Waiting for the agent to acknowledge this message/)).toBeNull()
    )
  })

  it("shows and follows a workflow that started before the chat's loaded rows", async () => {
    const instanceId = '6f1c2f0e-3f0a-4c56-9d8e-0a4f5d1b7c11'
    const step = (revision: number, question: string): WorkflowSnapshot => ({
      instanceId,
      revision,
      active: true,
      suspended: false,
      paused: false,
      draft: {},
      route: {
        pluginKey: 'lab.check-in',
        generation: '1',
        revision: '1',
        workflow: {
          id: 'check-in',
          slashCommand: 'check-in',
          title: 'Check-in',
          handler: 'check-in',
          schemaVersion: 1,
          surfaces: ['composer', 'transcript'],
          tools: [{ id: 'ask', description: 'Ask', input: 'json' }]
        }
      },
      view: {
        version: 1,
        title: 'Check-in',
        stepId: `step-${revision}`,
        blocks: [{ id: 'ask', title: question }]
      }
    })
    const workflowRow = (revision: number) =>
      journalRow(
        'workflow',
        1,
        {
          kind: 'plugin-workflow',
          version: 1,
          sessionId: 'session',
          provider: 'codex',
          pluginKey: 'lab.check-in',
          workflowId: 'check-in',
          instanceId,
          revision,
          payload: {}
        },
        { revision }
      )
    let current = step(4, 'Who is it for?')
    fakeHost.start({
      items: [
        userRow('u2', 9, 'newer question'),
        ...Array.from({ length: 300 }, (_, index) =>
          journalRow(`t${index}`, index + 10, {
            kind: 'turn',
            turnId: `t${index}`,
            state: 'completed'
          })
        )
      ],
      older: [workflowRow(4)],
      capabilities: [...FAKE_HOST_CAPABILITIES, CHAT_WORKFLOW_CAPABILITY],
      answer: (method) => (method === 'agentSession.workflow.read' ? current : undefined)
    })
    open()

    expect(await screen.findByText('Who is it for?')).toBeInTheDocument()

    await waitFor(() => expect(fakeHost.subscribed()).toBe(true))
    current = step(5, 'What should it cost?')
    act(() => fakeHost.batch([workflowRow(5)]))
    expect(await screen.findByText('What should it cost?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Load older messages' })).toBeInTheDocument()
  })

  it('stops the running turn', async () => {
    fakeHost.start(working)
    open()

    fireEvent.click(await findComposerStop())

    await waitFor(() => expect(fakeHost.calls('agentSession.cancel')).toHaveLength(1))
    expect(document.querySelector('[data-native-chat-root="true"]')).toHaveAttribute(
      'data-native-chat-working',
      'true'
    )
  })

  it('answers an approval with the option pressed', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go'), approvalRow('ask-1', 2)] })
    open()

    fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }))

    await waitFor(() => expect(fakeHost.calls('agentSession.respondToApproval')).toHaveLength(1))
    expect(fakeHost.calls('agentSession.respondToApproval')[0]).toMatchObject({
      itemId: 'ask-1',
      expectedRevision: 1,
      optionId: 'allow'
    })
  })

  it('opens the waiting plan from its chip and closes it again', async () => {
    fakeHost.start({
      items: [
        userRow('u1', 1, 'go'),
        approvalRow('ask-1', 2),
        journalRow('plan-1', 3, {
          kind: 'plan',
          version: 1,
          status: 'waiting',
          text: 'Rename the module first.',
          approvalItemId: 'ask-1'
        })
      ]
    })
    open()
    expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: 'Review plan' }))

    const panel = screen.getByRole('region', { name: 'Plan' })
    expect(await within(panel).findByText('Rename the module first.')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Keep planning' })).toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: 'Close plan' }))
    expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull()
  })

  it('shows a peer session its footer in place of the composer', async () => {
    fakeHost.start({
      items: [userRow('u1', 1, 'go')],
      answer: (method) =>
        method === 'agentSession.options'
          ? {
              models: [],
              current: {},
              peer: { name: 'fable', retired: false, peerKey: 'p', leadSessionId: 'lead' }
            }
          : undefined
    })
    open()

    expect(await screen.findByText(/Read-only peer session/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  })
})
