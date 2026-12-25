import { afterEach, expect, it, vi } from 'vitest'
import type { VerificationChecklist } from '../../../shared/verification-checklist'
import type { ChatCards } from '../../native-chat/evidence-cards/evidence-cards'
import type { HostModuleCall } from './host-module'
import { present } from './present-module'

const REPORT = {
  title: '2024',
  summary: 'It grew.',
  sections: [{ metrics: [{ label: 'Total', value: '412' }] }]
}

/** One chat whose views are only remembered; the journal behind them has its own tests. */
function openChat(
  checks: HostModuleCall['checks'] = null,
  cards: ChatCards = { show: async () => null, find: async () => null, accessChanged: () => {} }
) {
  const versions = new Map<string, number>()
  const summaries: string[] = []
  const call: HostModuleCall = {
    scope: { host: 'local', workspace: 'folder-1', session: 'chat-1', generation: 'process-1' },
    turnId: null,
    turnOf: async () => null,
    checks,
    runBoundary: null,
    knowledge: null,
    capabilities: null,
    signal: new AbortController().signal,
    views: {
      open: async ({ viewId, summary }) => {
        summaries.push(summary)
        versions.set(viewId, 1)
        return { ok: true, viewId, version: 1 }
      },
      version: async (viewId) => versions.get(viewId) ?? null,
      revise: () => Promise.reject(new Error('only a card is revised')),
      summarize: () => Promise.reject(new Error('only a card is revised')),
      cards
    },
    toolStarted: async () => {},
    reported: () => [],
    command: () => {},
    note: () => {}
  }
  return {
    summaries,
    publish: (report: unknown) => present.requests.publish({ callId: 'call-1', report }, call),
    receipt: (report: unknown) => present.requests.receipt({ callId: 'call-1', report }, call)
  }
}

it('finds a report by the arguments the model wrote, before Pi made them fit', async () => {
  const chat = openChat()
  const shown = await chat.publish(REPORT)
  const written = {
    title: 2024,
    template: null,
    summary: 'It grew.',
    sections: { title: null, metrics: { label: 'Total', value: 412, delta: null } }
  }
  expect(shown).toMatchObject({ status: 'shown' })
  expect(await chat.receipt(written)).toEqual({ receipt: Object(shown).receipt })
})

it('doesn’t take another report for the same one when a provider reuses the call id', async () => {
  const chat = openChat()
  await chat.publish(REPORT)
  expect(await chat.receipt({ ...REPORT, title: '2025' })).toEqual({ receipt: null })
})

const PLAN = {
  template: 'plan.v1',
  title: 'Plan',
  data: {
    items: [
      { id: 'test', label: 'Add a test' },
      { id: 'fix', label: 'Fix it', needs: ['test'] }
    ],
    checks: [{ id: 'unit', claim: 'passed' }]
  }
}
const PASSED: VerificationChecklist = {
  version: 1,
  revision: 'list-1',
  input: { kind: 'folder', id: 'abcdef012345678' },
  checkedAt: 0,
  impact: 'known',
  requirements: { coverage: 'none', revision: null },
  items: [
    {
      id: 'check:unit',
      title: 'Unit tests',
      kind: 'tests',
      status: 'passed',
      reason: null,
      evidence: []
    }
  ],
  omitted: 0,
  openCount: 0
}
const recorded = (current: () => Promise<VerificationChecklist | null>) => ({
  current,
  checklist: () => Promise.reject(new Error('waits for the turn to end')),
  evidence: async () => null,
  covering: async () => [],
  lastEnd: () => null,
  linkTests: async () => {},
  decideCorrection: () => Promise.reject(new Error('not asked')),
  settleCorrection: () => {}
})

afterEach(() => vi.useRealTimers())

it('answers a coding report with the choice its rows offer', async () => {
  const chat = openChat()
  expect(await chat.publish(PLAN)).toMatchObject({
    status: 'shown',
    receipt: { template: 'plan.v1' },
    decision: {
      v: 1,
      choose: 'many',
      options: [
        { id: 'test', needs: [] },
        { id: 'fix', needs: ['test'] }
      ]
    }
  })
  expect(await chat.publish(REPORT)).not.toHaveProperty('decision')
})

it('takes a passing check from Quirky’s record, not from the report', async () => {
  const chat = openChat(recorded(async () => PASSED))
  await chat.publish(PLAN)
  expect(chat.summaries[0]).toContain('Unit tests — passed for the files at abcdef012345')
})

it.each([
  ['fails', () => Promise.reject(new Error('no folder'))],
  ['takes too long', () => new Promise<null>(() => {})]
])('still shows the report when reading the record %s, without a pass', async (_how, read) => {
  vi.useFakeTimers()
  const chat = openChat(recorded(read))
  const shown = chat.publish(PLAN)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await shown).toMatchObject({ status: 'shown' })
  expect(chat.summaries[0]).toContain('not verified: Quirky couldn’t read its record')
})

const PROGRESS = { template: 'progress.v1', title: 'Fixing the retry' }

it('answers a report that is kept current with its card, and any other with a view of its own', async () => {
  const card = { viewId: 'card-1', version: 7 }
  const chat = openChat(null, {
    show: async () => ({ ok: true, ...card }),
    find: async () => card,
    accessChanged: () => {}
  })
  const receipt = { ...card, template: 'progress.v1' }
  expect(await chat.publish(PROGRESS)).toMatchObject({ status: 'shown', receipt })
  expect(await chat.receipt(PROGRESS)).toMatchObject({ receipt })
  expect(chat.summaries).toEqual([])

  expect(await chat.publish(REPORT)).toMatchObject({ receipt: { version: 1 } })
  expect(chat.summaries).toEqual([REPORT.summary])
})

it('sends the agent to ordinary text when the person closed the card', async () => {
  const chat = openChat(null, {
    show: async () => ({ ok: false }),
    find: async () => null,
    accessChanged: () => {}
  })
  expect(await chat.publish(PROGRESS)).toEqual({ status: 'unavailable' })
  expect(chat.summaries).toEqual([])
})

it('shows a card once as a plain report where no request can be followed', async () => {
  const chat = openChat()
  const shown = await chat.publish(PROGRESS)
  expect(shown).toMatchObject({ status: 'shown', receipt: { version: 1 } })
  expect(await chat.receipt(PROGRESS)).toEqual({ receipt: Object(shown).receipt })
})
