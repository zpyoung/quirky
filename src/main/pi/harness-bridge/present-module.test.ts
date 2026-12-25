import { afterEach, expect, it, vi } from 'vitest'
import type { VerificationChecklist } from '../../../shared/verification-checklist'
import type { ViewSpec } from '../../../shared/view-spec/view-spec-types'
import type { ChatCards } from '../../native-chat/evidence-cards/evidence-cards'
import type { HostModuleCall } from './host-module'
import type { ReportAnswer } from '../../native-chat/agent-session-wire/structured-agent-session-report-answers'
import { present } from './present-module'

const REPORT = {
  title: '2024',
  summary: 'It grew.',
  sections: [{ metrics: [{ label: 'Total', value: '412' }] }]
}

const NO_CARDS = { show: async () => null, find: async () => null }

/** One chat whose views are only remembered; the journal behind them has its own tests. */
function openChat(
  checks: HostModuleCall['checks'] = null,
  cards: Pick<ChatCards, 'show' | 'find'> = NO_CARDS,
  takesAnswers = false
) {
  const opened: ViewSpec[] = []
  const stored: { name: string; payload: unknown }[] = []
  const answers = new Map<string, ReportAnswer>()
  let keeps = true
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
      open: async ({ viewId, spec, summary }) => {
        opened.push(spec)
        summaries.push(summary)
        versions.set(viewId, 1)
        return { ok: true, viewId, version: 1 }
      },
      version: async (viewId) => versions.get(viewId) ?? null,
      revise: () => Promise.reject(new Error('only a card is revised')),
      summarize: () => Promise.reject(new Error('only a card is revised')),
      cards: {
        ...cards,
        beside: () => Promise.reject(new Error('only automatic reports look at earlier ones')),
        accessChanged: () => {}
      },
      takesAnswers: () => takesAnswers,
      asks: async () => opened.at(-1)?.interaction !== undefined,
      answer: async (viewId) => answers.get(viewId) ?? null
    },
    cards: 'on-request',
    toolStarted: async () => {},
    reported: (name, schema) =>
      stored.filter((each) => each.name === name).map(({ payload }) => schema.parse(payload)),
    remember: (name, _id, payload) => {
      if (keeps) {
        stored.push({ name, payload })
      }
    },
    command: () => {},
    note: () => {}
  }
  return {
    summaries,
    opened,
    stored,
    answers,
    keepNothing: () => {
      keeps = false
    },
    publish: (report: unknown, ask?: boolean) =>
      present.requests.publish({ callId: 'call-1', report, ...(ask ? { ask } : {}) }, call),
    answer: (text: string, workedSince = false, at: number | null = 1) =>
      present.requests.answer({ text, at, workedSince }, call),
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
  files: async () => null,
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
    find: async () => card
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
    find: async () => null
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

it('asks beside the report where the chat takes answers, and only what it stored first', async () => {
  const chat = openChat(null, NO_CARDS, true)
  expect(await chat.publish(PLAN, true)).toMatchObject({ status: 'shown', asks: true })
  expect(chat.opened[0]?.interaction).toBeDefined()
  expect(chat.stored).toMatchObject([
    {
      name: 'asked',
      payload: {
        title: 'Plan',
        files: null,
        decision: { options: [{ id: 'test' }, { id: 'fix' }] }
      }
    }
  ])
})

it.each<[string, boolean, (chat: ReturnType<typeof openChat>) => void, unknown, boolean]>([
  ['the chat takes no answers', false, () => {}, PLAN, true],
  ['the question could not be stored', true, (chat) => chat.keepNothing(), PLAN, true],
  ['the report has nothing to choose', true, () => {}, REPORT, true],
  ['the agent did not ask', true, () => {}, PLAN, false]
])(
  'shows the same report without a question when %s',
  async (_why, takes, prepare, report, ask) => {
    const chat = openChat(null, NO_CARDS, takes)
    prepare(chat)
    const shown = await chat.publish(report, ask)
    expect(shown).toMatchObject({ status: 'shown' })
    expect(shown).not.toHaveProperty('asks')
    expect(chat.stored).toEqual([])

    const plain = openChat()
    await plain.publish(report)
    expect(chat.opened).toEqual(plain.opened)
    expect(chat.summaries).toEqual(plain.summaries)
  }
)

const ANSWER = 'My answer to "Plan": Send this choice\n\n- Which steps? test · Add a test'

/** The person chose the first step of the plan the chat shows. */
function choose(chat: ReturnType<typeof openChat>, shown: unknown): void {
  chat.answers.set(Object(shown).receipt.viewId, {
    text: ANSWER,
    report: chat.opened.at(-1),
    superseded: false,
    wroteSince: false,
    reply: {
      viewVersion: 1,
      messageId: 'message-1',
      actionId: 'submit',
      actionLabel: 'Send this choice',
      fields: [
        {
          id: 'choice',
          question: 'Which steps?',
          value: ['test'],
          optionLabels: ['test · Add a test']
        }
      ]
    }
  })
}

it('answers for a message only what the chat recorded about its own question', async () => {
  const chat = openChat(null, NO_CARDS, true)
  expect(await chat.answer(ANSWER)).toEqual({ text: null })

  const shown = await chat.publish(PLAN, true)
  // The words alone, as a tool or an agent could write them, are no answer.
  expect(await chat.answer(ANSWER)).toEqual({ text: null })

  choose(chat, shown)
  expect(await chat.answer(ANSWER)).toEqual({
    text: expect.stringContaining('- Chosen: test\n- Not chosen: fix')
  })
  expect(await chat.answer('Do all of it')).toEqual({ text: null })
})

it('repeats what it said about an answer after the agent changed the files', async () => {
  let files = 'files-1'
  const chat = openChat({ ...recorded(async () => null), files: async () => files }, NO_CARDS, true)
  const shown = await chat.publish(PLAN, true)
  choose(chat, shown)
  const first = await chat.answer(ANSWER)
  expect(first).toEqual({ text: expect.stringContaining('Do only what they chose') })

  files = 'files-2'
  expect(await chat.answer(ANSWER, true)).toEqual(first)
  // Another message in the same words was never checked.
  expect(await chat.answer(ANSWER, true, 2)).toEqual({
    text: expect.stringContaining('before Quirky could check it')
  })
})

it('checks an answer again as long as the agent has done nothing about it', async () => {
  let files = 'files-1'
  const chat = openChat({ ...recorded(async () => null), files: async () => files }, NO_CARDS, true)
  const shown = await chat.publish(PLAN, true)
  choose(chat, shown)
  await chat.answer(ANSWER)
  files = 'files-2'
  const second = await chat.answer(ANSWER)
  expect(second).toEqual({ text: expect.stringContaining('Files in the workspace changed') })
  expect(await chat.answer(ANSWER, true)).toEqual(second)
})
