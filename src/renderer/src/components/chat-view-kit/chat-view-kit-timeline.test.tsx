// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import {
  AGENT_SESSION_REWIND_RECOVERY_CAPABILITY,
  AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY
} from '../../../../shared/agent-session-runtime-capabilities'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session-journal-types'
import type { ChatTimelineProps } from '../../../../packages/plugin-sdk/chat-view'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/structured-agent-session-read-owner'
import {
  FAKE_HOST_CAPABILITIES,
  fakeHost,
  journalRow,
  replyRow,
  userRow
} from '../native-chat/use-structured-agent-session-fake-host.test-support'
import { ChatSession } from '../chat/session/ChatSession'
import {
  ChatComposer,
  ChatTimeline,
  ChatTimelineItem,
  useChatItems,
  useChatOptions
} from './chat-view-kit'
import { ChatViewKitProvider } from './ChatViewKitProvider'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})
vi.mock('../chat/composer/Composer', () => ({
  Composer: () => <div data-composer-mode="chat" />
}))

function call(itemId: string, sequence: number, name: string): AgentJournalRenderItem {
  return journalRow(itemId, sequence, {
    kind: 'tool-call',
    name,
    callId: itemId,
    input: { file_path: `/${itemId}.ts` },
    state: 'completed'
  })
}

function ended(itemId: string, sequence: number, userItemId?: string): AgentJournalRenderItem {
  return journalRow(itemId, sequence, {
    kind: 'turn',
    turnId: itemId,
    state: 'completed',
    outcome: 'success',
    durationMs: 4000,
    ...(userItemId ? { userItemId } : { startedBy: 'agent' })
  })
}

const JOURNAL: AgentJournalRenderItem[] = [
  userRow('u1', 1, 'first question'),
  replyRow('note', 2, 'looking first'),
  call('c1', 3, 'Read'),
  call('c2', 4, 'Grep'),
  replyRow('a1', 5, 'first answer'),
  ended('t1', 6, 'u1'),
  userRow('u2', 7, 'second question'),
  call('c3', 8, 'Bash'),
  replyRow('a2', 9, 'second answer'),
  ended('t2', 10, 'u2'),
  ended('t3', 11),
  replyRow('a3', 12, 'said on my own')
]

// SAFETY: a kind from a newer host, which the journal keeps.
const HOLOGRAM = { kind: 'hologram', text: 'beamed up' } as never

let sessions = 0

type Drawn = { log: HTMLElement; root: HTMLElement }

async function drawn(container: HTMLElement): Promise<Drawn> {
  // Loading the chat remounts its transcript, so the log is looked up once the rows are in it.
  await within(container).findByText('said on my own')
  return { log: within(container).getByRole('log'), root: container }
}

async function builtIn(): Promise<Drawn> {
  sessions += 1
  const { container } = render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <ChatSession
          tabId="tab-1"
          sessionId={`timeline-${sessions}`}
          target={{ kind: 'local' }}
          agent="codex"
          isVisible
          isFocusedGroup
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  return drawn(container)
}

async function inView(
  props: ChatTimelineProps = {},
  { composer = true, extra }: { composer?: boolean; extra?: ReactNode } = {}
): Promise<Drawn> {
  sessions += 1
  const View = () => (
    <>
      <ChatTimeline {...props} />
      {composer ? <ChatComposer /> : null}
      {extra}
    </>
  )
  const { container } = render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <ChatViewKitProvider
          View={View}
          tabId="tab-1"
          sessionId={`timeline-${sessions}`}
          target={{ kind: 'local' }}
          agent="codex"
          isVisible
          isFocusedGroup
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  return drawn(container)
}

/** The transcript's markup, without the ids React and Radix number per mount, or the one control
 *  a view has no way to carry out. */
function markup({ log }: Drawn): string {
  const copy = document.createElement('div')
  copy.innerHTML = log.innerHTML
  for (const button of copy.querySelectorAll('button')) {
    if (button.textContent === 'Fork from this response') {
      button.remove()
    }
  }
  return copy.innerHTML.replace(/ (id|aria-controls|aria-labelledby|aria-describedby)="[^"]*"/g, '')
}

function turns({ log }: Drawn): HTMLElement[] {
  return [...log.querySelectorAll<HTMLElement>('[data-turn-key]')]
}

function footers(chat: Drawn): (string | null)[] {
  return turns(chat).map(
    (turn) => turn.querySelector('[data-chat-row="turn-footer"]')?.textContent ?? null
  )
}

const SWITCHED: AgentJournalRenderItem[] = [
  userRow('u1', 1, 'go'),
  journalRow('sw', 2, {
    kind: 'switch',
    fromAgent: 'claude',
    toAgent: 'codex',
    fromSegmentId: 'from',
    toSegmentId: 'to',
    resumed: false,
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch'
  }),
  userRow('u2', 3, 'again'),
  replyRow('a1', 4, 'said on my own')
]

function startRewindable(items: AgentJournalRenderItem[]): void {
  fakeHost.start({
    items,
    capabilities: [...FAKE_HOST_CAPABILITIES, AGENT_SESSION_REWIND_RECOVERY_CAPABILITY],
    answer: (method) =>
      method === 'agentSession.options'
        ? {
            models: [{ id: 'm', label: 'Model M', isDefault: true, efforts: [] }],
            current: { model: 'm' },
            rewind: { supported: true }
          }
        : undefined
  })
}

async function turnActions(chat: Drawn): Promise<string[]> {
  const names: string[] = []
  for (const trigger of within(chat.log).getAllByRole('button', { name: 'Turn actions' })) {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    const menu = await screen.findByRole('menu')
    names.push(
      ...within(menu)
        .getAllByRole('menuitem')
        .map((entry) => entry.textContent ?? '')
    )
    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  }
  return names
}

const rewindButtons = (): HTMLElement[] =>
  screen.queryAllByRole('button', { name: 'Rewind to here' })

describe('ChatTimeline beside the built-in Chat', () => {
  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    localStorage.clear()
  })

  it('draws the same turns, headers, folding and footers', async () => {
    fakeHost.start({ items: JOURNAL })
    const chat = await builtIn()
    const view = await inView()

    expect(turns(chat)).toHaveLength(3)
    expect(chat.log).toHaveTextContent('Codex continued on its own')
    expect(within(chat.log).getAllByRole('button', { expanded: false })).not.toHaveLength(0)
    expect(within(chat.log).getAllByRole('button', { name: 'Reply to message' })).not.toHaveLength(
      0
    )
    expect(view.log).not.toHaveTextContent('Fork from this response')
    expect(footers(view)).toEqual(footers(chat))
    expect(markup(view)).toBe(markup(chat))

    // Opening a folded turn works as it does in Chat.
    for (const each of [chat, view]) {
      fireEvent.click(each.log.querySelector('[data-chat-row="turn-stub"]')!)
    }
    expect(markup(view)).toBe(markup(chat))

    // Reply quotes into the view's composer.
    fireEvent.click(within(view.log).getAllByRole('button', { name: 'Reply to message' })[0]!)
    expect(
      within(view.root).getByRole('button', { name: 'Remove reply quote' })
    ).toBeInTheDocument()
  })

  it('stays the same when a view replaces nothing', async () => {
    fakeHost.start({ items: JOURNAL })
    const chat = await builtIn()
    const asked = vi.fn(() => undefined)
    const view = await inView({ renderItem: asked })

    expect(markup(view)).toBe(markup(chat))
    expect(asked).toHaveBeenCalled()
  })

  it('puts a replaced row in its own turn, which folds and counts as before', async () => {
    fakeHost.start({ items: JOURNAL })
    const chat = await builtIn()
    const replaced = new Set(['note', 'c2', 'a1', 'u2'])
    const view = await inView({
      renderItem: (item) =>
        replaced.has(item.id) ? <b data-mine={item.id}>mine {item.id}</b> : undefined
    })

    const [first, second] = turns(view)
    const mine = (turn: HTMLElement | undefined) =>
      [...(turn?.querySelectorAll('[data-mine]') ?? [])].map((node) =>
        node.getAttribute('data-mine')
      )
    expect(mine(first)).toEqual(['note', 'c2', 'a1'])
    expect(mine(second)).toEqual(['u2'])
    expect(view.log).not.toHaveTextContent('first answer')
    expect(view.log).not.toHaveTextContent('second question')
    expect(view.log).not.toHaveTextContent('/c2.ts')
    expect(first).toHaveTextContent('/c1.ts')

    const stub = (each: Drawn) => each.log.querySelector('[data-chat-row="turn-stub"]')
    expect(stub(view)?.textContent).toBe(stub(chat)?.textContent)
    expect(footers(view)).toEqual(footers(chat))
    // The replaced work row folds with the rail it stands on; the answer stays.
    const frame = (id: string) =>
      view.log.querySelector(`[data-mine="${id}"]`)?.closest('[data-turn-place]')
    expect(frame('note')).toHaveClass('hidden')
    expect(frame('a1')).not.toHaveClass('hidden')
    fireEvent.click(stub(view)!)
    expect(frame('note')).not.toHaveClass('hidden')
  })

  it('shows an unknown kind where the journal has it, and changes nothing else', async () => {
    const withUnknown = [
      journalRow('before-the-first', 0.5, HOLOGRAM),
      ...JOURNAL.slice(0, 3),
      journalRow('between-calls', 3.5, HOLOGRAM),
      ...JOURNAL.slice(3, 8),
      journalRow('before-answer', 8.5, HOLOGRAM),
      ...JOURNAL.slice(8)
    ]
    fakeHost.start({ items: withUnknown })
    const chat = await builtIn()
    const view = await inView()

    const [first, second] = turns(view)
    expect(first?.textContent).toMatch(/\/c1\.ts.*hologram.*\/c2\.ts.*first answer/s)
    expect(second?.textContent).toMatch(/\/c3\.ts.*hologram.*second answer/s)
    expect(view.log.querySelectorAll('[data-chat-item-kind="hologram"]')).toHaveLength(2)
    // One from before the first turn stands ahead of them all.
    expect(view.root.textContent).toMatch(/hologram.*Turn 1.*hologram.*Turn 2/s)
    expect(chat.log).not.toHaveTextContent('hologram')
    expect(footers(view)).toEqual(footers(chat))
    const stubs = (each: Drawn) =>
      [...each.log.querySelectorAll('[data-chat-row="turn-stub"]')].map((node) => node.textContent)
    expect(stubs(view)).toEqual(stubs(chat))
  })

  it('draws a flat list of the items a view chose, each still replaceable', async () => {
    fakeHost.start({ items: JOURNAL })
    const view = await inView({
      items: [
        { id: 'own', kind: 'message', role: 'assistant', text: 'said on my own' },
        { id: 'odd', kind: 'weather', text: 'rain' }
      ],
      renderItem: (item) => (item.id === 'odd' ? <b>replaced</b> : undefined)
    })

    expect(turns(view)).toHaveLength(0)
    expect(view.log).toHaveTextContent('said on my own')
    expect(view.log).toHaveTextContent('replaced')
    expect(view.log).not.toHaveTextContent('first question')
  })

  it('draws a copied tool, diff, turn and status item as it draws the original', async () => {
    const patch = (truncated: boolean) => ({
      head: '@@ -1 +1 @@\n-old\n+new',
      byteLength: 20,
      digest: 'd',
      truncated
    })
    fakeHost.start({
      items: [
        userRow('u1', 1, 'first question'),
        journalRow('running', 2, {
          kind: 'tool-call',
          name: 'Bash',
          callId: 'running',
          input: { command: 'make' },
          state: 'running'
        }),
        journalRow('note', 3, { kind: 'status', text: 'a note' }),
        journalRow('failed', 4, {
          kind: 'tool-call',
          name: 'Read',
          callId: 'failed',
          input: { file_path: '/gone' },
          state: 'failed',
          output: { head: 'no such file', byteLength: 12, digest: 'd', truncated: false }
        }),
        journalRow('whole', 5, { kind: 'diff', path: 'whole.ts', patch: patch(false) }),
        journalRow('cut', 6, { kind: 'diff', path: 'cut.ts', patch: patch(true) }),
        ended('t1', 7, 'u1'),
        ended('t2', 8),
        replyRow('a1', 9, 'said on my own')
      ]
    })
    const drawnByKit = new Set(['tool', 'diff', 'turn', 'status'])
    function Twice(): React.JSX.Element {
      const items = useChatItems().items.filter((item) => drawnByKit.has(item.kind))
      return (
        <>
          {[false, true].map((copied) => (
            <div key={String(copied)} data-testid={copied ? 'copies' : 'originals'}>
              {items.map((item) => (
                <ChatTimelineItem key={item.id} item={copied ? { ...item } : item} />
              ))}
            </div>
          ))}
        </>
      )
    }
    sessions += 1
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <ChatViewKitProvider
            View={Twice}
            tabId="tab-1"
            sessionId={`timeline-${sessions}`}
            target={{ kind: 'local' }}
            agent="codex"
            isVisible
            isFocusedGroup
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    const originals = () => screen.getByTestId('originals')
    const copies = () => screen.getByTestId('copies')
    await waitFor(() => expect(originals()).toHaveTextContent('cut.ts'))

    expect(markup({ log: copies(), root: copies() })).toBe(
      markup({ log: originals(), root: originals() })
    )
    expect(copies()).toHaveTextContent('Codex continued on its own')
    expect(copies()).toHaveTextContent('no such file')
  })

  it('draws a tool and a diff a view built from their fields', async () => {
    fakeHost.start({ items: JOURNAL })
    const tool = (id: string, state: 'running' | 'failed', output?: string) => ({
      id,
      kind: 'tool',
      tool: {
        callId: id,
        name: 'Bash',
        state,
        input: { command: id },
        ...(output ? { output } : {})
      }
    })
    const view = await inView({
      items: [
        { id: 'own', kind: 'message', role: 'assistant', text: 'said on my own' },
        tool('make', 'running'),
        tool('lint', 'failed', 'two problems'),
        {
          id: 'd1',
          kind: 'diff',
          diff: { path: 'whole.ts', patch: '@@ -1 +1 @@\n-old\n+new', truncated: false }
        },
        {
          id: 'd2',
          kind: 'diff',
          diff: { path: 'cut.ts', patch: '@@ -1 +1 @@\n-old', truncated: true }
        }
      ]
    })
    const row = (id: string) => view.log.querySelector(`[data-chat-reply-item="${id}"]`)

    expect(row('make')?.querySelector('[data-call-state]')).toHaveAttribute(
      'data-call-state',
      'running'
    )
    expect(row('lint')?.querySelector('[data-call-state]')).toHaveAttribute(
      'data-call-state',
      'failed'
    )
    expect(row('lint')).toHaveTextContent('two problems')
    expect(row('d1')).toHaveTextContent('+1')
    expect(row('d2')).toHaveTextContent('cut.ts')
    expect(row('d2')).not.toHaveTextContent('−1')
    expect(view.log.querySelector('[data-chat-item-kind]')).toBeNull()
  })

  it('offers no reply where the view draws no composer of the kit’s', async () => {
    fakeHost.start({ items: JOURNAL })
    const view = await inView({}, { composer: false })

    expect(within(view.log).queryByRole('button', { name: 'Reply to message' })).toBeNull()
  })

  it('offers rewind in Chat and nowhere in the kit’s timeline', async () => {
    startRewindable(JOURNAL)
    const chat = await builtIn()
    await waitFor(() => expect(rewindButtons()).not.toHaveLength(0))
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()

    function Ready(): React.JSX.Element {
      return <span>{useChatOptions().model?.label}</span>
    }
    const view = await inView({}, { composer: false, extra: <Ready /> })
    await within(view.root).findByText('Model M')

    expect(chat.log).not.toBe(view.log)
    expect(rewindButtons()).toEqual([])
    // No empty action line stands where the button was.
    for (const row of view.log.querySelectorAll('[data-chat-row="user"]')) {
      expect(row.children).toHaveLength(1)
    }
  })

  it('offers no rewind on a timeline item drawn alone', async () => {
    startRewindable(JOURNAL)
    function Alone(): React.JSX.Element {
      const { items } = useChatItems()
      const model = useChatOptions().model?.label
      return (
        <>
          <span>{model}</span>
          {items.map((item) => (
            <ChatTimelineItem key={item.id} item={item} />
          ))}
        </>
      )
    }
    sessions += 1
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <ChatViewKitProvider
            View={Alone}
            tabId="tab-1"
            sessionId={`timeline-${sessions}`}
            target={{ kind: 'local' }}
            agent="codex"
            isVisible
            isFocusedGroup
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    await screen.findByText('Model M')
    await screen.findByText('second question')

    expect(rewindButtons()).toEqual([])
  })

  it('leaves rewind out of a turn’s menu', async () => {
    startRewindable(SWITCHED)
    const chat = await builtIn()
    await waitFor(async () => expect((await turnActions(chat)).join()).toContain('Rewind here'))
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()

    function Ready(): React.JSX.Element {
      return <span>{useChatOptions().model?.label}</span>
    }
    const view = await inView({}, { extra: <Ready /> })
    await within(view.root).findByText('Model M')

    expect((await turnActions(view)).join()).not.toContain('Rewind')
  })

  it('leaves fork out of a turn’s menu, where a view can’t open the fork', async () => {
    fakeHost.start({
      items: SWITCHED,
      capabilities: [...FAKE_HOST_CAPABILITIES, AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY]
    })
    const offered = async (chat: Drawn): Promise<string[]> => {
      const trigger = within(chat.log).getAllByRole('button', { name: 'Turn actions' })[0]!
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
      const menu = await screen.findByRole('menu')
      const names = within(menu)
        .getAllByRole('menuitem')
        .map((entry) => entry.textContent ?? '')
      fireEvent.keyDown(menu, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      return names
    }

    expect((await offered(await builtIn())).join()).toContain('Fork from here')
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    expect((await offered(await inView())).join()).not.toContain('Fork')
  })
})

const REFUSED_ROW = agentJournalSubmissionKey('refused')
const REFUSED_REASON = "Codex didn't accept this message."

const REFUSED: AgentJournalSubmission = {
  clientMessageId: 'refused',
  fence: 3,
  payloadFingerprint: 'refused',
  dispatchState: 'rejected',
  providerItemId: null,
  reason: REFUSED_REASON,
  rejection: { kind: 'providerRejected' },
  submittedAt: 1,
  resolvedAt: 2
}

describe('a refused message', () => {
  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    localStorage.clear()
  })

  function startRefused(): void {
    fakeHost.start({
      items: [
        userRow(REFUSED_ROW, 1, 'refused question'),
        userRow('u2', 2, 'unanswered question'),
        ended('t2', 3, 'u2'),
        userRow('u3', 4, 'last question'),
        replyRow('a3', 5, 'said on my own'),
        ended('t3', 6, 'u3')
      ],
      page: { submissions: [REFUSED] }
    })
  }

  async function reason(chat: Drawn): Promise<HTMLElement> {
    return within(chat.log).findByText(REFUSED_REASON)
  }

  it('says why in place of No reply, alike in Chat and in a view', async () => {
    startRefused()
    const chat = await builtIn()
    const view = await inView()

    for (const each of [chat, view]) {
      expect(await reason(each)).toHaveAttribute('role', 'alert')
      const [refused, unanswered] = turns(each)
      expect(refused).toHaveTextContent(REFUSED_REASON)
      expect(refused).not.toHaveTextContent(/no reply/i)
      expect(unanswered).toHaveTextContent(/no reply/i)
      expect(within(each.log).getAllByRole('alert')).toHaveLength(1)
    }
    expect(markup(view)).toBe(markup(chat))
  })

  it('says why under a message the view draws itself', async () => {
    startRefused()
    const view = await inView({
      renderItem: (item) => (item.id === REFUSED_ROW ? <b>mine</b> : undefined)
    })

    await reason(view)
    expect(turns(view)[0]?.textContent).toContain(`mine${REFUSED_REASON}`)
  })

  it('says why once where the view wraps the item it was given', async () => {
    startRefused()
    const view = await inView({
      renderItem: (item) =>
        item.id === REFUSED_ROW ? (
          <section>
            <ChatTimelineItem item={item} />
          </section>
        ) : undefined
    })

    await reason(view)
    expect(turns(view)[0]).toHaveTextContent('refused question')
    expect(within(view.log).getAllByText(REFUSED_REASON)).toHaveLength(1)
  })

  it.each([
    ['its own items', (): ChatTimelineProps => ({})],
    ['a row it draws itself', (): ChatTimelineProps => ({ renderItem: () => <b>mine</b> })],
    [
      'the items it wraps',
      (): ChatTimelineProps => ({ renderItem: (item) => <ChatTimelineItem item={item} /> })
    ]
  ])('says why in a flat list of %s', async (_, props) => {
    startRefused()
    function Flat(): React.JSX.Element {
      const items = useChatItems().items.filter(
        (item) => item.id === REFUSED_ROW || item.text === 'said on my own'
      )
      return <ChatTimeline {...props()} items={items} />
    }
    sessions += 1
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <ChatViewKitProvider
            View={Flat}
            tabId="tab-1"
            sessionId={`timeline-${sessions}`}
            target={{ kind: 'local' }}
            agent="codex"
            isVisible
            isFocusedGroup
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    expect(await screen.findByText(REFUSED_REASON)).toHaveAttribute('role', 'alert')
  })
})
