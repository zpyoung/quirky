import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity,
  type AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { restartContinuationMessage } from '../../../shared/agent-session-restart-continuation'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import type {
  NativeChatBackgroundTaskBlock,
  NativeChatSubagentBlock
} from '../../../shared/native-chat-types'
import { backgroundTaskJournalBody } from '../../../shared/native-chat-background-task-row'
import { subagentFallbackText } from '../../../shared/native-chat-subagent-items'
import { structuredAgentSessionCommandTurn } from '../../../shared/structured-agent-session-command-turn-identity'
import {
  verificationChecklistBody,
  type VerificationItem
} from '../../../shared/verification-checklist'
import {
  closeTestJournalHostDatabase,
  createTrackedJournalOpener
} from '../agent-session-journal/journal-host-database-test-support'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import {
  createReportViews,
  type SessionReportViews
} from '../agent-session-wire/structured-agent-session-report-views'
import { StructuredAgentSessionVisuals } from '../agent-session-wire/structured-agent-session-visuals'
import { EvidenceCards } from './evidence-cards'

const PROGRESS = { template: 'progress.v1', title: 'Fixing the retry' }
const PENDING = { status: 'pending', reason: 'ci_running' } as const
const PASSED = { status: 'passed', reason: null } as const

const journals = createTrackedJournalOpener()
const visuals = new StructuredAgentSessionVisuals({ fence: () => 1 })
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-evidence-cards-'))
  // The journal's own work is real, so only the clock the cards wait on is held.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_000_000 })
})
afterEach(async () => {
  vi.useRealTimers()
  await journals.closeAll()
  await rm(root, { recursive: true, force: true })
})

async function elapse(ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += 20) {
    await vi.advanceTimersByTimeAsync(20)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const named = (name: string): AgentJournalItemIdentity => ({
  provider: 'quirky',
  clientMessageId: name
})

/** Each chat in a database of its own, so one can lose its host alone. */
async function openJournal(sessionId: string): Promise<AgentSessionJournal> {
  const stateDirectory = join(root, sessionId)
  await mkdir(stateDirectory, { recursive: true })
  return journals.open({
    identity: {
      sessionId,
      workspaceId: 'ws-1',
      hostId: 'host-1',
      agent: 'codex',
      providerHandle: codexProviderHandle(`thread-${sessionId}`)
    },
    stateDirectory,
    now: () => 1_000,
    mintEpoch: () => `epoch-${sessionId}`
  })
}

type Checks = Partial<VerificationItem>[]
type Helper = Pick<NativeChatSubagentBlock, 'state'> & Partial<NativeChatSubagentBlock>

/** One chat with its real journal, watched as the host watches it. */
async function openChat(sessionId = 'chat') {
  let journal = await openJournal(sessionId)
  let canWrite = true
  let mayShow: boolean | null = true
  let wrap = (writer: SessionReportViews): SessionReportViews => writer
  let cards: EvidenceCards
  /** When each revision of the newest card was written. */
  const writes: number[] = []
  let turn = ''

  const views = () =>
    journal.snapshot().items.flatMap(({ body }) => (body.kind === 'visual' ? [body] : []))
  const watch = () => {
    const watched = journal
    const writer = createReportViews({
      fence: () => 1,
      canWrite: () => canWrite,
      journal: async () => watched
    })
    const own = new EvidenceCards({
      writer: () => wrap(writer),
      journal: async () => watched,
      checkPlan: { refresh: async () => {}, correctionIds: () => [] },
      showsReports: () => mayShow,
      logger: () => ({
        warn: (message, { error }) => {
          throw new Error(message, { cause: error })
        },
        error: (message) => {
          throw new Error(message)
        }
      })
    })
    cards = own
    let version = views().at(-1)?.version
    watched.observeCommits(() => {
      const now = views().at(-1)?.version
      if (now !== version) {
        version = now
        writes.push(Date.now())
      }
      own.observe(sessionId, watched)
    })
    own.observe(sessionId, watched)
  }
  watch()

  const append = (name: string, body: AgentJournalItemBody, inTurn = true) =>
    journal.appendItem(named(name), body, {
      fence: 1,
      turnScope: inTurn
        ? { kind: 'turn', turnItemId: agentJournalItemKey(named(turn)) }
        : AGENT_JOURNAL_THREAD_SCOPE
    })
  const turnIs = async (
    state: 'running' | 'completed',
    more: Partial<AgentJournalTurnLifecycle> = {}
  ) => {
    await append(
      turn,
      agentJournalTurnBody({
        turnId: turn,
        state,
        userItemId: `quirky:message-${turn}`,
        startedAt: 1,
        ...(state === 'running' ? {} : { completedAt: 2, outcome: 'success' }),
        ...more
      }),
      false
    )
  }
  return {
    get journal() {
      return journal
    },
    writes,
    views,
    /** Quirky's own message after a restart, which opens the next turn. */
    continueAfterRestart: async (name: string) => {
      turn = name
      await append(
        `message-${name}`,
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: restartContinuationMessage({}) }]
        },
        false
      )
      await turnIs('running')
    },
    /** The person sends a message, and the agent starts on it. */
    ask: async (name: string) => {
      turn = name
      await turnIs('running')
    },
    finish: () => turnIs('completed'),
    stop: () => turnIs('completed', { state: 'interrupted', outcome: 'cancellation' }),
    cutShort: (outcome: AgentJournalTurnLifecycle['outcome']) =>
      turnIs('completed', { state: 'interrupted', outcome }),
    /** The person types a command, which its turn says in one of two ways. */
    command: async (name: string, says: Partial<AgentJournalTurnLifecycle>) => {
      const before = turn
      turn = name
      await turnIs('running', says)
      await turnIs('completed', says)
      turn = before
    },
    /** `more` stands beside the report in what the agent wrote. */
    show: async (report: object = PROGRESS, callId = `call-${turn}`, more: object = {}) => {
      await append(callId, {
        kind: 'tool-call',
        name: 'present',
        callId,
        input: { ...report, ...more },
        state: 'completed'
      })
      const shown = cards.of(sessionId).show({ callId, report }, new AbortController().signal)
      await elapse(600)
      return shown
    },
    find: (report: object = PROGRESS) => cards.of(sessionId).find({ callId: 'any', report }),
    checked: (checkedAt: number, items: Checks, files = 'aaaaaaaaaaaa') =>
      append(
        `checks-${turn}`,
        verificationChecklistBody({
          version: 1,
          revision: `list-${checkedAt}`,
          input: { kind: 'git-worktree', id: files },
          checkedAt,
          impact: 'known',
          requirements: { coverage: 'none', revision: null },
          items: items.map((item) => ({
            id: 'check:ci',
            title: 'Unit tests',
            kind: 'tests',
            status: 'passed',
            reason: null,
            evidence: [],
            ...item
          })),
          omitted: 0,
          openCount: items.filter(({ status }) => status !== 'passed').length
        })
      ),
    helper: (id: string, block: Helper) => {
      const own = { type: 'subagent' as const, id, label: `Helper ${id}`, groupId: turn, ...block }
      return append(`helper-${id}`, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: subagentFallbackText(own) }, own]
      })
    },
    background: (taskId: string, block: Partial<NativeChatBackgroundTaskBlock>) =>
      append(
        `background-${taskId}`,
        backgroundTaskJournalBody({
          type: 'background-task',
          taskId,
          kind: 'agent',
          label: `Helper ${taskId}`,
          state: 'working',
          ...block
        })
      ),
    /** What the newest card says, in its view and in the text above it. */
    says: () => {
      const { items } = journal.snapshot()
      const view = views().at(-1)
      const above = items.find(
        ({ itemId }) => itemId === agentJournalItemKey(named(`visual-summary:${view?.viewId}`))
      )?.body
      const [text] = above?.kind === 'message' ? above.blocks : []
      return { view: view?.spec.head ?? '', text: text?.type === 'text' ? text.text : '' }
    },
    update: (title: string) =>
      visuals.update(sessionId, journal, {
        viewId: views().at(-1)?.viewId ?? '',
        spec: { title, root: { type: 'callout', props: { tone: 'info', text: 'By hand' } } }
      }),
    close: () => visuals.close(sessionId, journal, { viewId: views().at(-1)?.viewId ?? '' }),
    /** The person's decision about reports, or null when their agent isn't known. */
    allowReports: async (allowed: boolean | null) => {
      mayShow = allowed
      cards.of(sessionId).accessChanged()
      await elapse(600)
    },
    allowWrites: (allowed: boolean) => {
      canWrite = allowed
    },
    wrapWriter: (next: typeof wrap) => {
      wrap = next
    },
    /** The host goes away without another look, and another one opens the chat. */
    restart: async (whileGone: () => Promise<unknown> = async () => {}) => {
      journal.observeCommits(() => {})
      await whileGone()
      await journal.close()
      closeTestJournalHostDatabase(join(root, sessionId))
      journal = await openJournal(sessionId)
      watch()
      await elapse(600)
    }
  }
}

it('brings a burst of 100 repeated and late records to one card, two writes a second', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.show()
  const helpers = ['a', 'b', 'c']
  const records: (() => Promise<unknown>)[] = Array.from({ length: 89 }, (_, at) => {
    // Every third record is the one before it again.
    const step = at % 3 === 2 ? at - 1 : at
    return step % 2 === 0
      ? () => chat.checked(100 + step, [PENDING])
      : step % 5 === 0
        ? () => chat.background('d', { startedAt: 10, tokens: step })
        : () =>
            chat.helper(helpers[step % 3] ?? '', { state: 'working', startedAt: 10, tokens: step })
  })
  const ended = { startedAt: 10, settledAt: 20 }
  records.push(
    () => chat.checked(500, [PASSED]),
    () => chat.helper('a', { ...ended, state: 'completed', tokens: 1200 }),
    () => chat.helper('b', { ...ended, state: 'failed' }),
    () => chat.helper('c', { ...ended, state: 'stopped' }),
    () => chat.background('d', { ...ended, state: 'done' }),
    () => chat.finish(),
    // Sent before the end, and told after it.
    () => chat.checked(150, [PENDING]),
    () => chat.helper('a', { state: 'working', startedAt: 10, tokens: 40 }),
    () => chat.helper('b', { state: 'working', startedAt: 10 }),
    () => chat.helper('c', { state: 'working', startedAt: 5 }),
    () => chat.background('d', { startedAt: 10 })
  )
  expect(records).toHaveLength(100)
  chat.writes.length = 0

  for (const record of records) {
    await record()
    await elapse(20)
  }
  await elapse(600)

  expect(chat.views()).toHaveLength(1)
  for (const said of Object.values(chat.says())) {
    expect(said).toContain('The agent finished its run')
    expect(said).toContain('Checks: 1 of 1 passed')
    expect(said).toContain('Delegated work: 2 of 4 finished, 1 failed, 1 canceled')
    expect(said).toContain('finished, 1200 tokens')
  }
  expect(chat.writes.length).toBeGreaterThan(2)
  const tooSoon = chat.writes.filter((at, index) => at - (chat.writes[index - 2] ?? 0) < 1000)
  expect(tooSoon).toEqual([])
  const settled = chat.journal.cursor()
  await elapse(2000)
  expect(chat.journal.cursor()).toEqual(settled)
  const turns = chat.journal.snapshot().items.filter(({ body }) => body.kind === 'turn')
  expect(turns).toHaveLength(1)

  // The rows end on what came late, and a new host has only the rows.
  const last = chat.views()
  await chat.restart(() => chat.helper('a', { state: 'working', startedAt: 10, tokens: 50 }))
  expect(chat.views()).toEqual(last)
  await chat.background('d', { startedAt: 30 })
  await elapse(600)
  expect(chat.says().view).toContain('1 of 4 finished, 1 failed, 1 running, 1 canceled')
})

it('goes on with the same card after a restart during CI, and leaves other chats alone', async () => {
  const [chat, other] = [await openChat(), await openChat('other')]
  for (const each of [chat, other]) {
    await each.ask('fix')
    await each.checked(100, [PENDING])
    await each.show(PROGRESS, 'call-1', { ask: true })
    await each.finish()
    await elapse(600)
  }
  const [mine, theirs] = [chat.views(), other.views()]
  expect(mine[0]?.viewId).not.toBe(theirs[0]?.viewId)
  expect(chat.says().view).toContain('1 running')

  await other.restart()
  await chat.restart(() => chat.checked(200, [PASSED]))

  expect(chat.says().view).toContain('Checks: 1 of 1 passed')
  expect(chat.views()).toMatchObject([{ viewId: mine[0]?.viewId }])
  expect(other.views()).toEqual(theirs)
  expect(await chat.find()).toEqual({
    viewId: mine[0]?.viewId,
    version: chat.views()[0]?.version
  })
})

it('calls a pass out of date once the files it ran on have changed', async () => {
  const chat = await openChat()
  await chat.ask('measure')
  await chat.checked(100, [PASSED])
  const items = [{ id: 'cold', label: 'Cold start', value: 80, unit: 'ms', kind: 'observed' }]
  const report = {
    template: 'benchmark.v1',
    title: 'Speed',
    data: { items, checks: [{ id: 'ci' }] }
  }
  await chat.show(report)
  expect(chat.says().view).toContain('passed for the files at aaaaaaaaaaaa')

  await chat.checked(200, [{ status: 'stale', reason: 'input_changed' }], 'bbbbbbbbbbbb')
  await elapse(600)
  for (const said of Object.values(chat.says())) {
    expect(said).toContain('Out of date: a check named here last ran on other files')
    expect(said).not.toContain('passed for the files')
  }
  // New numbers under the same title belong on the same card.
  const [first] = items
  const again = { ...report, data: { ...report.data, items: [{ ...first, value: 60 }] } }
  expect(await chat.show(again, 'second')).toMatchObject({ ok: true })
  expect(chat.views()).toHaveLength(1)
  expect(chat.says().view).toContain('60 ms')
})

it('never writes to a closed card again, and lets its text say how it ended', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.helper('a', { state: 'working', startedAt: 10 })
  await chat.show()
  await chat.close()
  const closed = chat.views()

  await chat.helper('a', { state: 'completed', startedAt: 10, settledAt: 20 })
  await elapse(600)
  expect(chat.says().text).toContain('0 of 1 finished')
  await chat.finish()
  await elapse(600)
  expect(chat.says().text).toContain('1 of 1 finished')
  // What it cost is only known later.
  await chat.helper('a', { state: 'completed', startedAt: 10, settledAt: 20, tokens: 900 })
  await elapse(600)
  expect(chat.says().text).toContain('finished, 900 tokens')
  expect(await chat.show(PROGRESS, 'again')).toEqual({ ok: false })
  await chat.restart(() => chat.helper('a', { state: 'failed', startedAt: 30, settledAt: 40 }))
  expect(chat.views()).toEqual(closed)
})

it('ends with the request: canceled work says so, and what still ran is unavailable', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.checked(100, [PENDING])
  await chat.helper('a', { state: 'working', startedAt: 10 })
  await chat.helper('b', { state: 'working', startedAt: 10 })
  await chat.show()
  await chat.helper('b', { state: 'stopped', startedAt: 10, settledAt: 20 })
  await chat.finish()
  await elapse(600)
  expect(chat.says().view).toContain('0 of 2 finished, 1 running, 1 canceled')

  await chat.ask('something else')
  await elapse(600)
  for (const said of Object.values(chat.says())) {
    expect(said).toContain('0 of 2 finished, 1 canceled, 1 unavailable')
    expect(said).toContain('it was still running when updates ended')
    expect(said).toContain('ended when you sent another message')
  }
  const last = chat.views()
  await chat.checked(200, [{ status: 'failed', reason: 'failed' }])
  await elapse(600)
  expect(chat.views()).toEqual(last)
  // Nor does a new host say more about it.
  const text = chat.says()
  await chat.restart(() => chat.helper('a', { state: 'completed', startedAt: 10, settledAt: 30 }))
  expect(chat.views()).toEqual(last)
  expect(chat.says()).toEqual(text)

  await chat.show()
  expect(chat.views()).toHaveLength(2)
})

it('goes on past a command that started no agent run', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.helper('a', { state: 'working', startedAt: 10 })
  await chat.show()
  await chat.stop()
  await elapse(600)
  const stopped = chat.says()
  expect(stopped.view).toContain('The agent was stopped')

  await chat.command('/quirky-tools', { commandOnly: true })
  const { turnId } = structuredAgentSessionCommandTurn('/compact')
  await chat.command('/compact', { turnId })
  await elapse(600)
  expect(chat.says()).toEqual(stopped)
  await chat.restart()
  await chat.helper('a', { state: 'completed', startedAt: 10, settledAt: 30 })
  await elapse(600)
  expect(chat.says().view).toContain('Delegated work: 1 of 1 finished')
  expect(chat.views()).toHaveLength(1)
})

it('goes on when Quirky asks the agent to continue after a restart', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.show()
  await chat.cutShort(undefined)
  await elapse(600)
  await chat.restart()
  await chat.continueAfterRestart('again')
  await elapse(600)
  expect(chat.says().view).toContain('The agent is working')
  expect(chat.says().view).toContain('kept current until your next message')
  expect(chat.views()).toHaveLength(1)
})

it.each([
  ['failure', 'The agent’s run failed'],
  ['superseded', 'The agent was stopped'],
  [undefined, 'The agent’s run was interrupted']
] as const)(
  'reads an interrupted turn with outcome %s as the chat does',
  async (outcome, words) => {
    const chat = await openChat()
    await chat.ask('fix')
    await chat.show()
    await chat.cutShort(outcome)
    await elapse(600)
    expect(chat.says().view).toContain(words)
  }
)

it('gets its last words from the next host when the first was gone as the request ended', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.helper('a', { state: 'working', startedAt: 10 })
  await chat.show()
  await chat.finish()
  await elapse(600)
  await chat.restart(() => chat.ask('something else'))
  expect(chat.views()).toHaveLength(1)
  for (const said of Object.values(chat.says())) {
    expect(said).toContain('1 unavailable')
    expect(said).toContain('ended when you sent another message')
  }
})

it('ends when the person turns reports off, and only the agent can bring it back', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.helper('a', { state: 'working', startedAt: 10 })
  await chat.show()
  await chat.allowReports(false)
  for (const said of Object.values(chat.says())) {
    expect(said).toContain('The agent was still working when updates ended')
    expect(said).toContain('0 of 1 finished, 1 unavailable')
    expect(said).toContain('ended when Reports was turned off')
  }
  const last = chat.views()
  await chat.helper('a', { state: 'completed', startedAt: 10, settledAt: 20 })
  await elapse(600)
  expect(await chat.show(PROGRESS, 'refused')).toEqual({ ok: false })
  await chat.allowReports(true)
  await chat.restart()
  expect(chat.views()).toEqual(last)

  expect(await chat.show(PROGRESS, 'again')).toMatchObject({ ok: true })
  expect(chat.views()).toHaveLength(1)
  expect(chat.says().view).toContain('1 of 1 finished')
  expect(chat.says().view).toContain('kept current until your next message')
})

it('goes by the last decision about reports while the agent isn’t known', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.helper('a', { state: 'working', startedAt: 10 })
  await chat.show()
  await chat.allowReports(null)
  await chat.helper('a', { state: 'completed', startedAt: 10, settledAt: 20 })
  await elapse(600)
  expect(chat.says().view).toContain('1 of 1 finished')

  // The plugin is turned off as a whole: its agent leaves before the card is written.
  void chat.allowReports(false)
  await chat.allowReports(null)
  expect(chat.says().view).toContain('ended when Reports was turned off')
})

it('redraws once over a revision it didn’t write, and gives way when that goes on', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.show()
  await chat.update('Changed by a command')
  await chat.checked(100, [PASSED])
  await elapse(600)
  expect(chat.says().view).toContain('Checks: 1 of 1 passed')

  let tries = 0
  chat.wrapWriter((writer) => ({
    ...writer,
    revise: async (input) => {
      tries += 1
      await chat.update(`Change ${tries}`)
      return writer.revise(input)
    }
  }))
  await chat.checked(200, [PENDING])
  await elapse(2000)
  await chat.checked(300, [PASSED])
  await elapse(2000)
  expect(tries).toBe(2)
  expect(chat.views()).toHaveLength(1)
  expect(chat.says().view).toContain('Change 2')
})

it('keeps nothing of a check that left the plan, and waits while the host can’t write', async () => {
  const chat = await openChat()
  await chat.ask('fix')
  await chat.checked(100, [PASSED, { id: 'check:old', title: 'Old migration' }])
  await chat.show()
  expect(chat.says().view).toContain('Old migration')

  chat.allowWrites(false)
  await chat.checked(200, [PASSED])
  await elapse(600)
  expect(chat.says().view).toContain('Old migration')
  chat.allowWrites(true)
  await chat.finish()
  await elapse(600)
  for (const said of Object.values(chat.says())) {
    expect(said).toContain('Checks: 1 of 1 passed')
    expect(said).not.toContain('Old migration')
  }
})

it('has no card to keep before a person asked for anything', async () => {
  const chat = await openChat()
  const call = { callId: 'call', report: PROGRESS }
  const cards = new EvidenceCards({
    writer: () => {
      throw new Error('nothing to write')
    },
    journal: async () => chat.journal,
    checkPlan: { refresh: async () => {}, correctionIds: () => [] },
    showsReports: () => true,
    logger: () => ({ warn: () => {}, error: () => {} })
  })
  expect(await cards.of('chat').show(call, new AbortController().signal)).toBeNull()
  expect(await cards.of('chat').find(call)).toBeNull()
})
