// Which reports a request ends up with, by how the person set them. The chat's journal, its views
// and its cards are the real ones; only the agent that calls the tool is played.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import type { CardMode } from '../../../shared/harness-bridge/card-mode'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { createReportAnswers } from '../../native-chat/agent-session-wire/structured-agent-session-report-answers'
import { createReportViews } from '../../native-chat/agent-session-wire/structured-agent-session-report-views'
import { EvidenceCards } from '../../native-chat/evidence-cards/evidence-cards'
import type { HostModuleCall } from './host-module'
import { present } from './present-module'

const journals = createTrackedJournalOpener()
let stateDirectory: string

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), 'automatic-reports-'))
})
afterEach(async () => {
  await journals.closeAll()
  await rm(stateDirectory, { recursive: true, force: true })
})

const plan = (title: string, ...labels: string[]) => ({
  template: 'plan.v1',
  title,
  data: { items: labels.map((label, index) => ({ id: `step-${index + 1}`, label })) }
})
const named = (name: string): AgentJournalItemIdentity => ({
  provider: 'quirky',
  clientMessageId: name
})

async function openChat({ takesAnswers = false } = {}) {
  const journal = await journals.open({
    identity: {
      sessionId: 'chat-1',
      workspaceId: 'folder-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory,
    now: () => 1,
    mintEpoch: () => 'epoch-1'
  })
  const writer = createReportViews({
    fence: () => 1,
    canWrite: () => true,
    journal: async () => journal
  })
  /** Each host process has cards of its own and nothing but the journal in common. */
  const startHost = () =>
    new EvidenceCards({
      writer: () => writer,
      journal: async () => journal,
      checkPlan: { refresh: async () => {}, correctionIds: () => [] },
      showsReports: () => true,
      logger: () => ({ warn: () => {}, error: () => {} })
    })
  let cards = startHost()
  let mode: CardMode = 'automatic'
  const asked: { name: string; payload: unknown }[] = []
  const call = (): HostModuleCall => ({
    scope: { host: 'local', workspace: 'folder-1', session: 'chat-1', generation: 'process-1' },
    turnId: null,
    turnOf: async () => null,
    checks: null,
    runBoundary: null,
    knowledge: null,
    capabilities: null,
    signal: new AbortController().signal,
    views: {
      ...writer,
      ...createReportAnswers({
        takesAnswers: () => takesAnswers,
        record: () => null,
        journal: async () => journal
      }),
      cards: cards.of('chat-1')
    },
    cards: mode,
    toolStarted: async () => {},
    reported: (name, schema) =>
      asked.filter((each) => each.name === name).map(({ payload }) => schema.parse(payload)),
    remember: (name, _id, payload) => asked.push({ name, payload }),
    command: () => {},
    note: () => {}
  })
  return {
    /** The person sends a message, and the agent starts on it. */
    ask: (turn: string) =>
      journal.appendItem(
        named(turn),
        agentJournalTurnBody({
          turnId: turn,
          state: 'running',
          userItemId: `quirky:message-${turn}`,
          startedAt: 1
        }),
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      ),
    set: (next: CardMode) => {
      mode = next
    },
    restart: () => {
      cards = startHost()
    },
    publish: (callId: string, report: unknown, more: object = {}) =>
      present.requests.publish({ callId, report, ...more }, call()),
    shown: () =>
      journal
        .snapshot()
        .items.flatMap(({ body }) =>
          body.kind === 'visual' ? [`${body.title} v${body.version}`] : []
        )
  }
}

it('keeps a request to one report, which a later one of its title replaces', async () => {
  const chat = await openChat()
  await chat.ask('one')
  const first = await chat.publish('call-1', plan('Move the cache', 'Add the table'))
  expect(first).toMatchObject({ status: 'shown', receipt: { version: 1 } })
  const later = await chat.publish('call-2', plan('Move the cache', 'Add it', 'Copy the rows'))
  expect(later).toMatchObject({
    status: 'shown',
    receipt: { viewId: Object(first).receipt.viewId, version: 2 }
  })

  const refused = { status: 'unavailable', already: 'Move the cache' }
  expect(await chat.publish('call-3', plan('Another plan', 'A step'))).toEqual(refused)
  chat.restart()
  expect(await chat.publish('call-4', plan('Another plan', 'A step'))).toEqual(refused)
  const progress = { template: 'progress.v1', title: 'Moving' }
  expect(await chat.publish('call-5', progress)).toEqual(refused)
  expect(chat.shown()).toEqual(['Move the cache v2'])
})

it('shows only one of two reports that are asked for at once, and the same call once', async () => {
  const chat = await openChat()
  await chat.ask('one')
  const answers = await Promise.all([
    chat.publish('call-1', plan('First', 'A step')),
    chat.publish('call-2', plan('Second', 'A step')),
    chat.publish('call-1', plan('First', 'A step'))
  ])
  expect(answers).toMatchObject([
    { status: 'shown' },
    { status: 'unavailable', already: 'First' },
    { status: 'shown', receipt: { version: 1 } }
  ])
  expect(chat.shown()).toEqual(['First v1'])
})

it('never writes over a question, so its answer still fits what the person read', async () => {
  const chat = await openChat({ takesAnswers: true })
  await chat.ask('one')
  const question = plan('Which steps', 'Add the table', 'Copy the rows')
  expect(await chat.publish('call-1', question, { ask: true })).toMatchObject({ asks: true })
  expect(await chat.publish('call-2', plan('Which steps', 'Only one'))).toEqual({
    status: 'unavailable',
    already: 'Which steps'
  })
  expect(chat.shown()).toEqual(['Which steps v1'])
})

it('counts a new message’s reports anew, and none that the person asked for', async () => {
  const chat = await openChat()
  await chat.ask('one')
  await chat.publish('call-1', plan('First', 'A step'))
  await chat.ask('two')
  await chat.publish('call-2', plan('First', 'A step'))
  chat.set('on-request')
  await chat.publish('call-3', plan('Asked for', 'A step'))
  expect(chat.shown()).toEqual(['First v1', 'First v1', 'Asked for v1'])
})

it('shows nothing new in text only, and still answers for what was shown before', async () => {
  const chat = await openChat()
  await chat.ask('one')
  const shown = await chat.publish('call-1', plan('First', 'A step'))
  chat.set('text')
  expect(await chat.publish('call-1', plan('First', 'A step'))).toMatchObject({
    status: 'shown',
    receipt: Object(shown).receipt
  })
  expect(await chat.publish('call-2', plan('Second', 'A step'))).toEqual({ status: 'unavailable' })
  expect(chat.shown()).toEqual(['First v1'])
})
