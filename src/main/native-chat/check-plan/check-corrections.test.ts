import { afterEach, describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../agent-session-timeline/provider-timeline-assembler-test-support'
import { CheckCorrections, type CorrectionRun, type CorrectionSpending } from './check-corrections'
import {
  CHAT,
  ciCheck,
  openCheckPlanChat,
  removeCheckPlanChats,
  review
} from './check-plan-chat-test-support'
import { ALL_SPENT, type CorrectionProgress, type SpentAllowance } from './check-plan-records'

afterEach(async () => {
  await closeProviderTimelineRigs()
  removeCheckPlanChats()
})

const RUN_UNIT = 'pnpm unit src/retry.ts'
const MESSAGE = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Leave it.' }]
} as const

type Rig = Awaited<ReturnType<typeof openProviderTimelineRig>>

/** A chat with real checks and a real journal, whose agent and CI only say what the test does. */
async function openCorrectedChat(kind: 'git' | 'folder' = 'folder', spending?: CorrectionSpending) {
  const chat = openCheckPlanChat(kind)
  const { journal }: Rig = await openProviderTimelineRig()
  const replaced: { request: string | null } = { request: null }
  const open = () =>
    new CheckCorrections({
      records: chat.records,
      judge: (sessionId) => chat.service.judge(sessionId),
      directory: async () => chat.directory,
      journal: () => journal,
      spending,
      replacedRequest: () => replaced.request,
      now: () => chat.world.now
    })
  let corrections = open()
  let turns = 0
  await chat.begin()

  const ask = async (messageId: string, more: Partial<AgentJournalTurnLifecycle> = {}) => {
    turns += 1
    const turnId = `turn-${turns}`
    const say = (state: AgentJournalTurnLifecycle['state'], completedAt?: number) =>
      journal.appendItem(
        { provider: 'quirky', clientMessageId: turnId },
        agentJournalTurnBody({
          turnId,
          state,
          userItemId: agentJournalSubmissionKey(messageId),
          startedAt,
          ...(completedAt === undefined ? {} : { completedAt }),
          ...more
        }),
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    const startedAt = chat.world.now
    await say('running')
    return {
      turnId,
      end: (state: 'completed' | 'interrupted' = 'completed') => say(state, chat.world.now)
    }
  }
  const run = (turnId: string | null, more: Partial<CorrectionRun> = {}): CorrectionRun => ({
    source: turnId === null ? 'late-ci' : 'run-end',
    turnId,
    calls: [],
    stop: new AbortController().signal,
    messageTakenAt: null,
    messageWaiting: () => false,
    ...more
  })
  return {
    chat,
    journal,
    ask,
    fail: async (content = 'broken\n') => {
      chat.write('src/retry.ts', content)
      await chat.run(RUN_UNIT, { state: 'failed' })
    },
    atRunEnd: (turnId: string, more?: Partial<CorrectionRun>, sessionId = CHAT) =>
      corrections.decide(sessionId, run(turnId, more)),
    spent: () => corrections.spent(CHAT)!,
    replaced,
    lateReport: () => corrections.decide(CHAT, run(null)),
    settle: (operationId: string, state: CorrectionProgress) =>
      corrections.settle(CHAT, operationId, state),
    outcome: async () => corrections.withOutcome(CHAT, await chat.checklist()).correction,
    midTurn: async () => corrections.whileRunning(CHAT, await chat.checklist()),
    restart: () => {
      chat.restart()
      corrections = open()
    }
  }
}

it('gives a request one correction, whoever asks, how often, or after a restart', async () => {
  const { ask, fail, atRunEnd, lateReport, settle, outcome, restart } = await openCorrectedChat()
  const turn = await ask('message-1')
  await fail()
  const answers = await Promise.all([
    atRunEnd(turn.turnId),
    atRunEnd(turn.turnId),
    lateReport(),
    atRunEnd(turn.turnId)
  ])
  const [allowed, ...more] = answers.flatMap((each) => (each.action === 'correct' ? [each] : []))
  expect(more).toEqual([])
  expect(allowed).toMatchObject({ remaining: 0, message: expect.stringContaining('Unit tests') })
  // What else is open comes along as evidence, and asks for nothing.
  expect(allowed?.message).toContain(
    'For your information only, these have no current pass:\n- Rendered UI: not verified\n- Benchmarks: skipped\n\nFix the cause'
  )
  const { operationId } = allowed!
  const spent = { action: 'finish', reason: 'spent', remaining: 0, operationId }

  restart()
  await expect(atRunEnd(turn.turnId)).resolves.toEqual(spent)
  expect(settle(operationId, 'started')).toBe(true)
  await turn.end()
  restart()
  await expect(lateReport()).resolves.toEqual(spent)
  await expect(outcome()).resolves.toEqual({
    operationId,
    remaining: 0,
    outcome: 'failed',
    reason: null
  })
})

it('lets a late CI report race the end of a run for the same files', async () => {
  const { chat, ask, fail, atRunEnd, lateReport, settle, restart } = await openCorrectedChat('git')
  const turn = await ask('message-1')
  await fail()
  const local = await atRunEnd(turn.turnId)
  chat.world.ci = [ciCheck('ui chat', { conclusion: 'failure' })]
  await chat.service.readCi(CHAT, review(), chat.commit())
  await expect(chat.items()).resolves.toMatchObject({
    'check:unit': 'failed',
    'check:ui': 'failed'
  })
  await turn.end()
  restart()
  const late = await Promise.all([lateReport(), lateReport()])
  expect(local.action).toBe('correct')
  expect(late.map((each) => each.action === 'finish' && each.reason)).toEqual(['spent', 'spent'])
  expect(late.every((each) => each.operationId === local.operationId)).toBe(true)
  expect(settle(local.operationId!, 'started')).toBe(true)
})

it('gives a late CI report that comes first the allowance, for the turn it opens too', async () => {
  const { chat, ask, atRunEnd, lateReport, fail } = await openCorrectedChat('git')
  const turn = await ask('message-1')
  chat.write('src/retry.ts', 'edited\n')
  const head = chat.commit()
  await turn.end()
  chat.world.ci = [ciCheck('ui chat', { conclusion: 'failure' })]
  await chat.service.readCi(CHAT, review(), head)
  const answer = await lateReport()
  if (answer.action !== 'correct') {
    throw new Error(`no correction: ${answer.reason}`)
  }
  expect(answer.message).toContain('- Evidence: https://github.com/acme/app/actions/runs/1')
  expect(answer.message).toContain('don’t wait for it')

  const correction = await ask(answer.operationId)
  await fail()
  await expect(atRunEnd(correction.turnId)).resolves.toMatchObject({
    reason: 'spent',
    operationId: answer.operationId
  })
})

it('counts the time and the cost of the whole request, whoever opened its runs', async () => {
  const { chat, ask, fail, atRunEnd } = await openCorrectedChat()
  const earlier = { at: chat.world.now, costMicros: 9_000_000 }
  chat.world.now += 1
  const first = await ask('message-1')
  const spent = (costMicros: number) => ({ at: chat.world.now, costMicros })
  const calls = [earlier, spent(3_000_000)]
  chat.world.now += 10 * 60_000
  await first.end()
  const own = await ask('message-1', { startedBy: 'agent', userItemId: undefined })
  await fail()
  calls.push(spent(2_000_000))
  await expect(atRunEnd(own.turnId, { calls })).resolves.toMatchObject({ reason: 'cost-limit' })

  const allowed = await atRunEnd(own.turnId, { calls: calls.slice(0, 2) })
  if (allowed.action !== 'correct') {
    throw new Error(`no correction: ${allowed.reason}`)
  }
  expect(allowed.budget.costMicros).toBe(2_000_000)
  expect(allowed.budget.workMs).toBeLessThanOrEqual(20 * 60_000)
  expect(allowed.budget.workMs).toBeGreaterThan(19 * 60_000)
})

it('counts a call that ended before its turn’s start was recorded, and none of the turn before', async () => {
  const { chat, ask, fail, atRunEnd } = await openCorrectedChat()
  const clock = chat.world
  const spentNow = (costMicros: number) => ({ at: (clock.now += 10), costMicros })
  const earlier = await ask('message-1')
  const requestedAt = (clock.now += 10)
  const calls = [spentNow(4_000_000)]
  await earlier.end()
  calls.push(spentNow(3_000_000))
  clock.now += 10
  const turn = await ask('message-2', { requestedAt })
  await fail()
  const allowed = await atRunEnd(turn.turnId, { calls })
  expect(allowed).toMatchObject({ action: 'correct', budget: { costMicros: 2_000_000 } })
})

describe('starts nothing', () => {
  type Opened = Awaited<ReturnType<typeof openCorrectedChat>>
  const stopped = AbortSignal.abort()

  it.each<
    [string, string, Partial<CorrectionRun>, ((opened: Opened) => Promise<unknown>) | undefined]
  >([
    ['the agent was stopped', 'stopped', { stop: stopped }, undefined],
    ['the agent holds a message', 'message-waiting', { messageWaiting: () => true }, undefined],
    [
      'a message is queued',
      'message-waiting',
      {},
      ({ journal }) =>
        journal.queuedMessages.insert({
          messageId: 'queued',
          body: { ...MESSAGE, blocks: [...MESSAGE.blocks] },
          fingerprint: 'queued',
          hostInstance: 'host-1'
        })
    ],
    [
      'a message is on its way',
      'message-waiting',
      {},
      ({ journal }) =>
        journal.appendSubmission({
          clientMessageId: 'sent',
          payloadFingerprint: 'sent',
          body: { ...MESSAGE, blocks: [...MESSAGE.blocks] },
          fence: 1
        })
    ],
    [
      'the request worked for half an hour',
      'time-limit',
      {},
      async ({ chat }) => void (chat.world.now += 30 * 60_000)
    ],
    [
      'the request cost its limit',
      'cost-limit',
      { calls: [{ at: Date.parse('2026-12-25'), costMicros: 5_000_000 }] },
      undefined
    ]
  ])('when %s, and keeps the allowance', async (_case, reason, run, before) => {
    const opened = await openCorrectedChat()
    const turn = await opened.ask('message-1')
    await opened.fail()
    await before?.(opened)
    await expect(opened.atRunEnd(turn.turnId, run)).resolves.toEqual({
      action: 'finish',
      reason,
      remaining: 1,
      operationId: null
    })
    expect(opened.chat.records.corrections(CHAT)).toEqual([])
  })

  it('for a stop that comes while the files are read', async () => {
    const { ask, fail, atRunEnd, chat } = await openCorrectedChat()
    const turn = await ask('message-1')
    await fail()
    const stopping = new AbortController()
    const deciding = atRunEnd(turn.turnId, { stop: stopping.signal })
    stopping.abort()
    await expect(deciding).resolves.toMatchObject({ reason: 'stopped' })
    await chat.checklist()
    expect(chat.records.corrections(CHAT)).toEqual([])
  })

  it('for a turn that was stopped, or while the agent works', async () => {
    const { ask, fail, lateReport } = await openCorrectedChat()
    const turn = await ask('message-1')
    await fail()
    await expect(lateReport()).resolves.toMatchObject({ reason: 'busy' })
    await turn.end('interrupted')
    await expect(lateReport()).resolves.toMatchObject({ reason: 'stopped' })
    const command = await ask('message-2', { commandOnly: true })
    await command.end()
    await expect(lateReport()).resolves.toMatchObject({ reason: 'stopped' })
  })

  it('for a check that still runs in CI', async () => {
    const { chat, ask, atRunEnd } = await openCorrectedChat('git')
    const turn = await ask('message-1')
    chat.write('src/retry.ts', 'edited\n')
    chat.world.ci = [ciCheck('ui chat', { status: 'in_progress', conclusion: null })]
    await chat.service.readCi(CHAT, review(), chat.commit())
    await expect(atRunEnd(turn.turnId)).resolves.toMatchObject({ reason: 'waiting' })
  })
})

it('corrects a new request’s own failures, and none it already tried on the same files', async () => {
  const { chat, ask, fail, atRunEnd, outcome } = await openCorrectedChat()
  const first = await ask('message-1')
  await fail()
  const { operationId } = await atRunEnd(first.turnId)
  await first.end()

  const talk = await ask('message-2')
  await expect(atRunEnd(talk.turnId)).resolves.toMatchObject({ reason: 'nothing-failed' })
  await chat.run(RUN_UNIT, { state: 'failed' })
  await expect(atRunEnd(talk.turnId)).resolves.toMatchObject({ reason: 'unchanged' })
  await talk.end()
  await expect(outcome()).resolves.toMatchObject({ outcome: 'withheld', reason: 'unchanged' })

  const edit = await ask('message-3')
  await fail('broken again\n')
  const next = await atRunEnd(edit.turnId)
  expect(next.action).toBe('correct')
  expect(next.operationId).not.toBe(operationId)
})

it('leaves a failure to the message that the agent took after it', async () => {
  const { chat, ask, fail, atRunEnd } = await openCorrectedChat()
  const turn = await ask('message-1')
  await fail()
  const messageTakenAt = (chat.world.now += 1)
  await expect(atRunEnd(turn.turnId, { messageTakenAt })).resolves.toMatchObject({
    reason: 'nothing-failed'
  })
})

it('calls nothing it corrects passed or failed before the turn has ended', async () => {
  const { chat, ask, fail, atRunEnd, settle, midTurn } = await openCorrectedChat()
  chat.world.requirements = {
    revision: 'scope-1',
    requirements: [{ id: 'REQ-1', title: 'Retries stop', checks: ['unit'] }]
  }
  const said = async () => {
    const { items, openCount } = await midTurn()
    expect(openCount).toBe(items.filter(({ status }) => status !== 'passed').length)
    return items.flatMap(({ id, status, reason }) =>
      ['check:unit', 'requirement:REQ-1'].includes(id) ? [reason ?? status] : []
    )
  }
  const inCorrection = ['being_corrected', 'being_corrected']
  const turn = await ask('message-1')
  await fail()
  expect(await said()).toEqual(['failed', 'failed'])
  const operationId = (await atRunEnd(turn.turnId)).operationId!
  expect(await said()).toEqual(inCorrection)
  settle(operationId, 'started')
  await fail('broken again\n')
  expect(await said()).toEqual(inCorrection)
  chat.write('src/retry.ts', 'fixed\n')
  await chat.run(RUN_UNIT)
  expect(await said()).toEqual(inCorrection)
  await turn.end()
  expect(await said()).toEqual(['passed', 'passed'])

  // A request of the person's own that comes next reads the checks as they are.
  await ask('message-2')
  expect(await said()).toEqual(['passed', 'passed'])
})

describe('once the turn has ended, says that the correction', () => {
  it.each<[string, CorrectionProgress | null, 'completed' | 'interrupted', string, string | null]>([
    ['passed', 'started', 'completed', 'RUN', null],
    ['unconfirmed', 'started', 'completed', 'EDIT', null],
    ['stopped', 'started', 'interrupted', 'EDIT', null],
    ['stopped', 'cost-limit', 'completed', 'EDIT', 'cost-limit'],
    ['stopped', 'time-limit', 'completed', '', 'time-limit'],
    ['passed', 'cost-limit', 'completed', 'RUN', null],
    ['not-started', 'overtaken', 'interrupted', '', 'stopped'],
    ['not-started', 'overtaken', 'completed', '', 'message-waiting'],
    ['not-started', 'not-continued', 'completed', '', 'not-continued'],
    ['unknown', null, 'completed', '', null]
  ])('%s when it was %s and the turn %s', async (expected, state, end, work, reason) => {
    const { chat, ask, fail, atRunEnd, settle, outcome } = await openCorrectedChat()
    const turn = await ask('message-1')
    await fail()
    const { operationId } = await atRunEnd(turn.turnId)
    if (state) {
      settle(operationId!, state)
    }
    if (work) {
      chat.write('src/retry.ts', 'fixed\n')
    }
    if (work === 'RUN') {
      await chat.run(RUN_UNIT)
    }
    await expect(outcome()).resolves.toBeUndefined()
    await turn.end(end)
    await expect(outcome()).resolves.toEqual({
      operationId,
      remaining: 0,
      outcome: expected,
      reason
    })
  })

  it('hears of a limit after the start, and of nothing else twice', async () => {
    const { ask, fail, atRunEnd, settle, outcome } = await openCorrectedChat()
    const turn = await ask('message-1')
    await fail()
    const operationId = (await atRunEnd(turn.turnId)).operationId!
    expect(settle(operationId, 'started')).toBe(true)
    expect(settle(operationId, 'not-continued')).toBe(false)
    expect(settle(operationId, 'time-limit')).toBe(true)
    expect(settle(operationId, 'started')).toBe(false)
    await turn.end()
    await expect(outcome()).resolves.toMatchObject({ outcome: 'stopped', reason: 'time-limit' })
  })

  it('failed when another check fails, though its own passed', async () => {
    const { chat, ask, fail, atRunEnd, settle, outcome } = await openCorrectedChat('git')
    const turn = await ask('message-1')
    await fail()
    settle((await atRunEnd(turn.turnId)).operationId!, 'started')
    chat.write('src/retry.ts', 'fixed\n')
    await chat.run(RUN_UNIT)
    await turn.end()
    await expect(outcome()).resolves.toMatchObject({ outcome: 'passed' })
    chat.world.ci = [ciCheck('ui chat', { conclusion: 'failure' })]
    await chat.service.readCi(CHAT, review(), chat.commit())
    await expect(outcome()).resolves.toMatchObject({ outcome: 'failed' })
  })
})

it('keeps the correction for later when whoever pays for the chat allows no more', async () => {
  const spending: { limit: 'stopped' | 'cost-limit' | null; found: 'cost-limit' | null } = {
    limit: null,
    found: 'cost-limit'
  }
  const { ask, fail, atRunEnd } = await openCorrectedChat('folder', {
    // the reading is what shows that the limit is reached
    read: async () => {
      spending.limit ??= spending.found
    },
    refusal: () => spending.limit
  })
  const turn = await ask('message-1')
  await fail()
  const refused = { action: 'finish', remaining: 1, operationId: null }
  await expect(atRunEnd(turn.turnId)).resolves.toEqual({ ...refused, reason: 'cost-limit' })
  spending.limit = 'stopped'
  await expect(atRunEnd(turn.turnId)).resolves.toEqual({ ...refused, reason: 'stopped' })
  spending.limit = null
  spending.found = null
  await expect(atRunEnd(turn.turnId)).resolves.toMatchObject({ action: 'correct', remaining: 0 })
})

describe('a request another chat goes on with', () => {
  const NEXT = 'chat-2'
  const UNUSED: SpentAllowance = { corrections: 0, workedMs: 0, costMicros: 0, failures: [] }

  it.each<[string, Partial<SpentAllowance>, object]>([
    ['a correction', { corrections: 1 }, { action: 'finish', reason: 'spent', remaining: 0 }],
    ['money', { costMicros: 4_000_000 }, { action: 'correct', budget: { costMicros: 1_000_000 } }],
    ['an unknown amount', { costMicros: null }, { action: 'finish', reason: 'cost-unknown' }],
    ['all its time', { workedMs: 30 * 60_000 }, { action: 'finish', reason: 'time-limit' }]
  ])('has no more left than before after it used %s', async (_used, used, expected) => {
    const { chat, ask, fail, atRunEnd } = await openCorrectedChat()
    const { turnId } = await ask('message-1')
    await fail()
    chat.records.carry(CHAT, NEXT, { ...UNUSED, ...used })
    await expect(atRunEnd(turnId, {}, NEXT)).resolves.toMatchObject(expected)
  })

  it('takes along what it really used, and is not corrected for the same failure twice', async () => {
    const { chat, ask, fail, atRunEnd, spent } = await openCorrectedChat()
    const { turnId } = await ask('message-1')
    await fail()
    const calls = [{ at: chat.world.now, costMicros: 1_000_000 }]
    await atRunEnd(turnId, { calls })
    const used = spent()
    expect(used).toMatchObject({ corrections: 1, costMicros: 1_000_000 })
    chat.records.carry(CHAT, NEXT, { ...used, corrections: 0 })
    await expect(atRunEnd(turnId, {}, NEXT)).resolves.toMatchObject({ reason: 'unchanged' })
  })

  it('has an unknown cost while a turn has not ended', async () => {
    const { ask, atRunEnd, spent } = await openCorrectedChat()
    const first = await ask('message-1')
    await atRunEnd(first.turnId)
    await first.end()
    expect(spent().costMicros).toBe(0)
    await ask('message-1', { startedBy: 'agent' })
    expect(spent().costMicros).toBeNull()
  })

  it('leaves the next request of the new chat its own allowance, after a restart too', async () => {
    const { chat, ask, fail, atRunEnd, restart } = await openCorrectedChat()
    const first = await ask('message-1')
    await fail()
    chat.records.carry(CHAT, NEXT, ALL_SPENT)
    restart()
    await expect(atRunEnd(first.turnId, {}, NEXT)).resolves.toMatchObject({ action: 'finish' })
    await first.end()
    const second = await ask('message-2')
    await fail('worse\n')
    // Said again it gives the same allowance, so the new failure reaches the new chat.
    chat.records.carry(CHAT, NEXT, ALL_SPENT)
    await expect(atRunEnd(second.turnId, {}, NEXT)).resolves.toMatchObject({ action: 'correct' })
  })

  it('gets no correction in the chat it left', async () => {
    const { ask, fail, atRunEnd, replaced } = await openCorrectedChat()
    const { turnId } = await ask('message-1')
    await fail()
    replaced.request = agentJournalSubmissionKey('message-1')
    await expect(atRunEnd(turnId)).resolves.toMatchObject({ action: 'finish', reason: 'stopped' })
  })
})
