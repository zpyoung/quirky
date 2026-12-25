import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { adaptReport } from '../../../shared/harness-bridge/present-report'
import type { ViewSpec } from '../../../shared/view-spec/view-spec-types'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { createReportAnswers } from './structured-agent-session-report-answers'
import { createReportViews } from './structured-agent-session-report-views'
import { visualIdentity } from './structured-agent-session-visuals'

const VIEW = 'view-1'
const ANSWER =
  'My answer to "Plan": Send this choice\n\n- Which steps should be done? test · Add a test'

const journals = createTrackedJournalOpener()
let root: string
let journal: AgentSessionJournal
let clock = 1_000

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-report-answers-'))
  journal = await journals.open({
    identity: {
      sessionId: 'chat',
      workspaceId: 'ws-1',
      hostId: 'host-1',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-chat')
    },
    stateDirectory: root,
    now: () => (clock += 1),
    mintEpoch: () => 'epoch-chat'
  })
})
afterEach(async () => {
  await journals.closeAll()
  await rm(root, { recursive: true, force: true })
})

const answersOf = (takesAnswers = true) =>
  createReportAnswers({
    takesAnswers: () => takesAnswers,
    record: () => null,
    journal: async () => journal
  })

async function show(asks = true): Promise<ViewSpec> {
  const report = {
    template: 'plan.v1',
    title: 'Plan',
    data: { items: [{ id: 'test', label: 'Add a test' }] }
  }
  const adapted = adaptReport(report, null, null, asks)
  if (!adapted.ok) {
    throw new Error('the plan was refused')
  }
  const { spec, summary } = adapted
  const views = createReportViews({
    fence: () => 1,
    canWrite: () => true,
    journal: async () => journal
  })
  await views.open({ viewId: VIEW, spec, summary, signal: new AbortController().signal })
  return spec
}

const says = (role: 'user' | 'assistant', text: string) =>
  journal.appendItem(
    { provider: 'quirky', clientMessageId: `message-${(clock += 1)}` },
    { kind: 'message', role, blocks: [{ type: 'text', text }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

/** The host records an accepted answer in the view itself. */
async function accept(): Promise<void> {
  const body = journal.snapshot().items.find((item) => item.body.kind === 'visual')?.body
  if (body?.kind !== 'visual' || !body.interaction) {
    throw new Error('the plan did not ask')
  }
  const reply = {
    viewVersion: 1,
    messageId: 'message-1',
    actionId: 'submit',
    actionLabel: 'Send this choice',
    fields: [
      {
        id: 'choice',
        question: 'Which steps should be done?',
        value: ['test'],
        optionLabels: ['test · Add a test']
      }
    ]
  }
  await journal.appendItem(
    visualIdentity(VIEW),
    { ...body, interaction: { ...body.interaction, reply } },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

it('has an answer once the view holds one, whatever the messages of the chat say', async () => {
  const report = await show()
  expect(await answersOf().asks(VIEW)).toBe(true)
  await says('assistant', ANSWER)
  await says('user', ANSWER)
  expect(await answersOf().answer(VIEW)).toBeNull()

  await accept()
  expect(await answersOf().answer(VIEW)).toMatchObject({
    text: ANSWER,
    report,
    superseded: false,
    wroteSince: false,
    reply: { fields: [{ id: 'choice', value: ['test'] }] }
  })
  expect(await answersOf().answer('view-2')).toBeNull()
})

it('tells other words of the person since the report from the answer, and from the agent’s', async () => {
  await says('user', 'Make a plan')
  await show()
  await says('assistant', 'The plan is above.')
  await says('user', ANSWER)
  await accept()
  expect(await answersOf().answer(VIEW)).toMatchObject({ wroteSince: false })

  await says('user', 'Do the docs as well')
  expect(await answersOf().answer(VIEW)).toMatchObject({ wroteSince: true })
})

it('asks nothing where nobody can answer, or where the report has no question', async () => {
  await show(false)
  expect(await answersOf().asks(VIEW)).toBe(false)
  expect(await answersOf().asks('view-2')).toBe(false)
})

it('says a question was not asked once the chat takes no answers, unless it has one', async () => {
  await show()
  expect(await answersOf(false).asks(VIEW)).toBe(false)
  await accept()
  expect(await answersOf(false).asks(VIEW)).toBe(true)
})
