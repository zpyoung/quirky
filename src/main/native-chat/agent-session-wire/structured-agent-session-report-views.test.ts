import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { createReportViews } from './structured-agent-session-report-views'
import { StructuredAgentSessionVisuals, visualIdentity } from './structured-agent-session-visuals'

const VIEW = 'view-1'
const SUMMARY = 'Two packages grew.'
const SPEC = {
  title: 'Bundle size',
  root: { type: 'table' as const, props: { columns: ['Package'], rows: [['zxcvbn']] } }
}

const journals = createTrackedJournalOpener()
let root: string
let clock: number

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-report-views-'))
  clock = 1_000
})
afterEach(async () => {
  await journals.closeAll()
  await rm(root, { recursive: true, force: true })
})

const openJournal = (sessionId: string): Promise<AgentSessionJournal> =>
  journals.open({
    identity: {
      sessionId,
      workspaceId: 'ws-1',
      hostId: 'host-1',
      agent: 'codex',
      providerHandle: codexProviderHandle(`thread-${sessionId}`)
    },
    stateDirectory: root,
    now: () => (clock += 1),
    mintEpoch: () => `epoch-${sessionId}`
  })

function reportsOf(journal: AgentSessionJournal, canWrite = () => true) {
  const views = createReportViews({ fence: () => 1, canWrite, journal: async () => journal })
  return {
    ...views,
    show: (signal = new AbortController().signal, viewId = VIEW) =>
      views.open({ viewId, spec: SPEC, summary: SUMMARY, signal })
  }
}

const shown = (journal: AgentSessionJournal) =>
  journal.snapshot().items.map(({ body }) => body.kind)

it('writes the summary as a reply and the view once, however often it is asked', async () => {
  const journal = await openJournal('chat')
  const reports = reportsOf(journal)

  const answers = await Promise.all([reports.show(), reports.show()])
  answers.push(await reports.show())

  expect(answers).toEqual(answers.map(() => ({ ok: true, viewId: VIEW, version: 1 })))
  expect(shown(journal)).toEqual(['message', 'visual'])
  expect(journal.snapshot().items[0]?.body).toMatchObject({
    role: 'assistant',
    blocks: [{ type: 'text', text: SUMMARY }]
  })
  expect(await reports.version(VIEW)).toBe(1)
})

it('leaves a view the chat has changed since, and answers with its revision', async () => {
  const journal = await openJournal('chat')
  const reports = reportsOf(journal)
  await reports.show()
  const visuals = new StructuredAgentSessionVisuals({ fence: () => 1 })
  await visuals.update('chat', journal, { viewId: VIEW, spec: { ...SPEC, title: 'Newer' } })

  expect(await reports.show()).toEqual({ ok: true, viewId: VIEW, version: 2 })
  expect(journal.itemBody(agentJournalItemKey(visualIdentity(VIEW)))).toMatchObject({
    version: 2,
    spec: { head: expect.stringContaining('Newer') }
  })
})

it('writes nothing for a call that was given up on, and shows it when asked again', async () => {
  const journal = await openJournal('chat')
  const reports = reportsOf(journal)

  expect(await reports.show(AbortSignal.abort())).toMatchObject({ ok: false })
  expect(shown(journal)).toEqual([])
  expect(await reports.version(VIEW)).toBeNull()

  expect(await reports.show()).toMatchObject({ ok: true })
  expect(shown(journal)).toEqual(['message', 'visual'])
})

it('adds only the view when the summary was already written', async () => {
  const journal = await openJournal('chat')
  await journal.appendItem(
    { provider: 'quirky', clientMessageId: `visual-summary:${VIEW}` },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: SUMMARY }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

  expect(await reportsOf(journal).show()).toMatchObject({ ok: true, version: 1 })
  expect(shown(journal)).toEqual(['message', 'visual'])
})

it('writes nothing while the host can’t write', async () => {
  const journal = await openJournal('chat')
  expect(await reportsOf(journal, () => false).show()).toEqual({ ok: false, reason: 'unwritable' })
  expect(shown(journal)).toEqual([])
})

it('knows nothing of a report in another chat', async () => {
  await reportsOf(await openJournal('chat')).show()
  expect(await reportsOf(await openJournal('other')).version(VIEW)).toBeNull()
})
