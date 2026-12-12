// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session-journal-types'
import type { NativeChatWorkDetail } from '../../../../../shared/native-chat-appearance-settings'
import { projectChatTurns } from '../chat-turns'
import { planChatTranscript } from '../chat-transcript-plan'
import {
  ChatWorkRunOverridesProvider,
  useChatWorkRunOverridesStore
} from '../chat-work-run-overrides'
import { chatTaskRoster } from '../chat-task-roster'
import { StaticTaskRoster } from './static-task-roster.test-fixture'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'
import { WorkRun } from './Activity'
import { AskRow } from './AskRow'

const readItem = vi.hoisted(() => vi.fn())
vi.mock(import('@/runtime/structured-agent-session-client'), async (importOriginal) => ({
  ...(await importOriginal()),
  supportsStructuredAgentSessionItemDetail: async () => true,
  readStructuredAgentSessionItem: readItem
}))

afterEach(() => {
  cleanup()
  readItem.mockReset()
  vi.useRealTimers()
})

const env: ChatTurnEnv = {
  sessionId: 'session-1',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: async () => undefined,
  cancelAsk: () => {},
  markdown: { assets: undefined, onOpenLink: () => {} },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  hostServesV1ChatMethods: true
}

let sequence = 0
function row(itemId: string, body: AgentJournalItemBody): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, body, sequence, observedAt: 1_000 * sequence }
}

const command = (itemId: string, exitCode = 0) =>
  row(itemId, {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: `echo ${itemId}` },
    callId: itemId,
    state: exitCode === 0 ? 'completed' : 'failed',
    exitCode
  })

/** SC-5's run: eight commands, the sixth exiting 1, then a reply that closes the run. */
function sc5Items(): AgentJournalRenderItem[] {
  return [
    row('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }),
    ...['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => command(id)),
    command('c6', 1),
    command('c7'),
    command('c8'),
    row('a1', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] })
  ]
}

function Runs({
  items,
  workDetail,
  live,
  turnEnv,
  trailing = false,
  findStepKey,
  drawAsks = false
}: {
  items: AgentJournalRenderItem[]
  workDetail: NativeChatWorkDetail
  live: boolean
  turnEnv?: ChatTurnEnv
  trailing?: boolean
  findStepKey?: string
  drawAsks?: boolean
}): React.JSX.Element {
  const overrides = useChatWorkRunOverridesStore('session-1')
  const turns = projectChatTurns(items, { sessionAgent: 'claude' })
  const plan = planChatTranscript(turns, { sessionId: 'session-1', epoch: 1 })
  const runs = turns.flatMap(
    (turn) => plan.rowsByTurn.get(turn.key)?.filter((planned) => planned.kind === 'run') ?? []
  )
  return (
    <ChatTurnEnvContext.Provider value={turnEnv ?? env}>
      <ChatWorkRunOverridesProvider value={overrides}>
        {findStepKey ? (
          <>
            <button
              type="button"
              onClick={() => overrides.setReveal({ stepKey: findStepKey, detail: false })}
            >
              reveal find step
            </button>
            <button type="button" onClick={() => overrides.setReveal(null)}>
              clear find reveal
            </button>
          </>
        ) : null}
        {runs.map((run) => (
          <WorkRun
            key={run.key}
            stepKeys={run.stepKeys}
            sources={plan.sources}
            boundaryAt={run.boundaryAt}
            live={live}
            trailing={trailing}
            turnEnded={!live}
            workDetail={workDetail}
            renderBlock={(block) =>
              drawAsks && block.type === 'ask' ? <AskRow item={block.item} /> : null
            }
          />
        ))}
      </ChatWorkRunOverridesProvider>
    </ChatTurnEnvContext.Provider>
  )
}

const drawnSteps = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-run-step]'))

describe('WorkRun', () => {
  it('names the subagent whose work a run is, keeping the summary (SC-13)', () => {
    const items = [
      row('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }),
      row('s1', {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'subagent', id: 'T3', label: 'Build T3', state: 'working', groupId: 'u1' }]
      }),
      {
        ...row('p1', {
          kind: 'approval',
          title: 'Run a command',
          detail: 'pnpm vitest run src/main/native-chat/shared-skills',
          options: [
            { id: 'allow', label: 'Allow' },
            { id: 'deny', label: 'Deny' }
          ],
          resolution: {
            state: 'resolved',
            selectedOptionId: 'allow',
            resolvedBy: 'phone',
            resolvedAt: 5_000
          }
        }),
        agentId: 'T3'
      },
      command('c1')
    ]
    const roster = chatTaskRoster({
      turns: projectChatTurns(items, { sessionAgent: 'claude' }),
      subagents: new Map(),
      backgroundTasks: { tasks: [], settledTasks: [] },
      prompts: []
    })
    render(
      <StaticTaskRoster roster={roster}>
        <Runs items={items} workDetail="compact" live={false} />
      </StaticTaskRoster>
    )
    const runs = Array.from(document.querySelectorAll<HTMLElement>('[data-work-run]'))
    expect(runs.map((run) => run.dataset.runProducer)).toEqual(['Build T3', undefined])
    expect(
      screen.getByRole('button', { name: /^Build T3 · .*allowed 1 request/i })
    ).toBeInTheDocument()
  })

  it('folds a Compact run to its failed step, open, and reveals the rest in order', () => {
    render(<Runs items={sc5Items()} workDetail="compact" live={false} />)
    const [failed] = drawnSteps()
    expect(drawnSteps()).toHaveLength(1)
    expect(failed).toHaveAttribute('data-step-failed', 'true')
    expect(failed?.querySelector('details')).toHaveAttribute('open')
    expect(screen.getByText('exit 1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show 7 more steps' }))
    expect(drawnSteps().map((step) => step.textContent)).toEqual(
      ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'].map((id) =>
        expect.stringContaining(`echo ${id}`)
      )
    )
  })

  it('opens every step in Detailed with only the failed output open', () => {
    render(<Runs items={sc5Items()} workDetail="detailed" live={false} />)
    const open = drawnSteps().filter((step) => step.querySelector('details[open]'))
    expect(drawnSteps()).toHaveLength(8)
    expect(open).toHaveLength(1)
    expect(open[0]).toHaveAttribute('data-step-failed', 'true')
  })

  it('opens a visible step on its output when it fails after it was drawn', () => {
    const user = row('u1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'go' }]
    })
    const call = (state: 'running' | 'failed'): AgentJournalRenderItem => ({
      itemId: 'c1',
      revision: state === 'running' ? 1 : 2,
      sequence: user.sequence + 1,
      observedAt: user.observedAt + 1_000,
      body: {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'echo c1' },
        callId: 'c1',
        state,
        ...(state === 'failed' ? { exitCode: 1 } : {})
      }
    })
    const { rerender } = render(<Runs items={[user, call('running')]} workDetail="detailed" live />)
    expect(drawnSteps()[0]?.querySelector('details')).not.toHaveAttribute('open')
    rerender(<Runs items={[user, call('failed')]} workDetail="detailed" live />)
    expect(drawnSteps()[0]).toHaveAttribute('data-step-failed', 'true')
    expect(drawnSteps()[0]?.querySelector('details')).toHaveAttribute('open')
  })

  it('keeps a run the reader opened while live open once the turn settles', () => {
    const items = sc5Items().filter(
      (item) => item.body.kind !== 'tool-call' || item.itemId !== 'c6'
    )
    const { rerender } = render(<Runs items={items} workDetail="compact" live />)
    const header = screen.getByRole('button', { expanded: false })
    fireEvent.click(header)
    rerender(<Runs items={items} workDetail="compact" live={false} />)
    expect(screen.getByRole('button', { expanded: true })).toBeInTheDocument()
    expect(drawnSteps()).toHaveLength(7)
  })

  it('keeps a hand-opened run and its loaded output when a revision lands as its own item', async () => {
    const payload = (head: string, truncated: boolean) => ({
      head,
      byteLength: 4_096,
      digest: 'd',
      truncated
    })
    const make = (itemId: string, state: 'running' | 'completed') =>
      row(itemId, {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'make' },
        callId: 'make-1',
        state,
        output: payload('partial', true)
      })
    const stored = make('x1', 'completed')
    readItem.mockResolvedValue({
      ...stored,
      body: { ...stored.body, output: payload('full output', false) }
    })
    const user = row('u1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'go' }]
    })
    const running = make('x1', 'running')
    const { rerender } = render(<Runs items={[user, running]} workDetail="compact" live />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const details = drawnSteps()[0]?.querySelector('details')
    if (!details) {
      throw new Error('the running call draws no step')
    }
    details.open = true
    // the reader's toggle; a second event from the DOM itself is ignored as no change
    fireEvent(details, new Event('toggle'))
    fireEvent.click(screen.getByRole('button', { name: 'Load full output' }))
    expect(await screen.findByText('full output')).toBeInTheDocument()

    // the host settles the call by writing a later item with the same call id
    rerender(
      <Runs items={[user, running, make('x2', 'completed')]} workDetail="compact" live={false} />
    )
    expect(screen.getByRole('button', { expanded: true })).toBeInTheDocument()
    expect(screen.getByText('full output')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load full output' })).not.toBeInTheDocument()
    expect(readItem).toHaveBeenCalledTimes(1)
  })

  it('reads a settled run as worked time and counts, with a dot for its tool kind', () => {
    render(<Runs items={sc5Items()} workDetail="compact" live={false} />)
    // eight observations pass between the first call and the reply that closes the run
    expect(screen.getByRole('button', { expanded: false })).toHaveTextContent(
      'Worked for 8s · ran 8 commands'
    )
  })

  it('words single counts in the singular from the English catalog', () => {
    const items = [
      row('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }),
      row('r1', {
        kind: 'tool-call',
        name: 'Read',
        input: { file_path: '/repo/a.ts' },
        callId: 'r1',
        state: 'completed'
      }),
      command('c1', 1),
      row('a1', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] })
    ]
    render(<Runs items={items} workDetail="compact" live={false} />)
    // toHaveTextContent matches substrings, so "read 1 files" would pass a plain string check
    expect(screen.getByRole('button', { expanded: false }).textContent).toMatch(
      /read 1 file, ran 1 command(?!s)/
    )
    expect(screen.getByRole('button', { name: 'Show 1 more step' })).toBeInTheDocument()
  })

  const HOST_START = 1_700_000_100_000
  const liveItems = (): AgentJournalRenderItem[] => [
    {
      itemId: 'u1',
      revision: 1,
      sequence: 1,
      observedAt: HOST_START - 1_000,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }
    },
    {
      itemId: 'c1',
      revision: 1,
      sequence: 2,
      observedAt: HOST_START,
      body: {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'sleep 64' },
        callId: 'c1',
        state: 'running'
      }
    }
  ]
  const liveHeader = (): string => {
    const header = document.querySelector('[data-run-live] button')
    if (!header) {
      throw new Error('the live run header is missing')
    }
    return header.textContent ?? ''
  }

  it('shows a remote live run elapsed time from the sampled host clock offset', () => {
    vi.useFakeTimers()
    vi.setSystemTime(HOST_START + 64_000 + 30_000)
    render(
      <Runs
        items={liveItems()}
        workDetail="compact"
        live
        trailing
        turnEnv={{
          ...env,
          target: { kind: 'environment', environmentId: 'env-1' },
          hostClockOffsetMs: 30_000
        }}
      />
    )
    expect(liveHeader()).toContain('Working · 1m 4s')
  })

  it('shows a local live run elapsed time on the shared clock', () => {
    vi.useFakeTimers()
    vi.setSystemTime(HOST_START + 64_000)
    render(<Runs items={liveItems()} workDetail="compact" live trailing />)
    expect(liveHeader()).toContain('Working · 1m 4s')
  })

  it('omits a remote live run elapsed time when no host clock sample arrived', () => {
    vi.useFakeTimers()
    vi.setSystemTime(HOST_START + 64_000)
    render(
      <Runs
        items={liveItems()}
        workDetail="compact"
        live
        trailing
        turnEnv={{ ...env, target: { kind: 'environment', environmentId: 'env-1' } }}
      />
    )
    // The only call is still running, so no count is invented for it and no elapsed is shown.
    expect(liveHeader()).toBe('Working')
  })

  it('counts a finished command in a remote live run header when no host clock sample arrived', () => {
    vi.useFakeTimers()
    vi.setSystemTime(HOST_START + 64_000)
    const items: AgentJournalRenderItem[] = [
      {
        itemId: 'u1',
        revision: 1,
        sequence: 1,
        observedAt: HOST_START - 2_000,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }
      },
      {
        itemId: 'c0',
        revision: 1,
        sequence: 2,
        observedAt: HOST_START - 1_000,
        body: {
          kind: 'tool-call',
          name: 'Bash',
          input: { command: 'echo done' },
          callId: 'c0',
          state: 'completed',
          exitCode: 0
        }
      },
      {
        itemId: 'c1',
        revision: 1,
        sequence: 3,
        observedAt: HOST_START,
        body: {
          kind: 'tool-call',
          name: 'Bash',
          input: { command: 'sleep 64' },
          callId: 'c1',
          state: 'running'
        }
      }
    ]
    render(
      <Runs
        items={items}
        workDetail="compact"
        live
        trailing
        turnEnv={{ ...env, target: { kind: 'environment', environmentId: 'env-1' } }}
      />
    )
    // The finished command counts; elapsed is still omitted without a host clock, and the
    // running command remains the step drawn as current.
    expect(liveHeader()).toBe('Working · ran 1 command')
    expect(drawnSteps()).toHaveLength(1)
    expect(drawnSteps()[0]?.textContent).toContain('sleep 64')
  })

  it('unwraps a truncated argument while find shows its step, then re-truncates on reset', () => {
    const arg = `echo ${'x'.repeat(80)} needle`
    const items = [
      row('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }),
      row('c1', {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: arg },
        callId: 'c1',
        state: 'completed',
        exitCode: 0
      }),
      row('a1', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] })
    ]
    const view = (findStepKey?: string) => (
      <Runs items={items} workDetail="detailed" live={false} findStepKey={findStepKey} />
    )
    const { rerender } = render(view())
    const stepKey = document
      .querySelector('[data-chat-find-step]')
      ?.getAttribute('data-chat-find-step')
    if (!stepKey) {
      throw new Error('the drawn step is missing')
    }
    rerender(view(stepKey))
    const field = () => document.querySelector('[data-chat-find-field="arg"]')
    const details = drawnSteps()[0]?.querySelector('details')
    if (!details) {
      throw new Error('the step disclosure is missing')
    }
    expect(field()).toHaveClass('truncate')
    expect(details).not.toHaveAttribute('open')
    const before = field()?.textContent
    fireEvent.click(screen.getByRole('button', { name: 'reveal find step' }))
    expect(field()).not.toHaveClass('truncate')
    expect(field()).toHaveAttribute('data-state', 'find-revealed')
    expect(field()?.textContent).toBe(before)
    // find's row-level reveal does not open the step's own disclosure
    expect(details).not.toHaveAttribute('open')
    // the reader's native toggle (the keyboard-operable summary) still works while revealed
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(details).toHaveAttribute('open')
    fireEvent.click(screen.getByRole('button', { name: 'clear find reveal' }))
    expect(field()).toHaveClass('truncate')
    expect(field()).not.toHaveAttribute('data-state')
    // reset removes only find's layer; the reader's choice stands
    expect(details).toHaveAttribute('open')
  })

  it('unwraps a truncated approval subject while find shows its receipt, then re-truncates on reset', () => {
    const subject = `Read the configuration file ${'x'.repeat(80)} needle`
    const items = [
      row('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }),
      command('c1'),
      row('ap1', {
        kind: 'approval',
        title: 'Allow workspace access?',
        detail: subject,
        options: [
          { id: 'allow-once', label: 'Allow once' },
          { id: 'deny', label: 'Deny' }
        ],
        resolution: {
          state: 'resolved',
          selectedOptionId: 'allow-once',
          resolvedBy: 'iPhone',
          resolvedAt: 9_000
        }
      }),
      row('a1', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] })
    ]
    const view = (findStepKey?: string) => (
      <Runs items={items} workDetail="detailed" live={false} findStepKey={findStepKey} drawAsks />
    )
    const { rerender } = render(view())
    const stepKey = Array.from(document.querySelectorAll('[data-chat-find-step]'))
      .find((step) => step.querySelector('[data-chat-find-field="subject"]'))
      ?.getAttribute('data-chat-find-step')
    if (!stepKey) {
      throw new Error('the approval step is missing')
    }
    rerender(view(stepKey))
    const field = () => document.querySelector('[data-chat-find-field="subject"]')
    const receipt = () => document.querySelector('[data-chat-ask="resolved"]')
    expect(field()).toHaveClass('truncate')
    expect(receipt()).not.toHaveAttribute('data-state')
    fireEvent.click(screen.getByRole('button', { name: 'reveal find step' }))
    expect(field()).not.toHaveClass('truncate')
    expect(receipt()).toHaveAttribute('data-state', 'find-revealed')
    expect(field()?.textContent).toBe(subject)
    fireEvent.click(screen.getByRole('button', { name: 'clear find reveal' }))
    expect(field()).toHaveClass('truncate')
    expect(receipt()).not.toHaveAttribute('data-state')
  })
})
