import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import evaluations from '../../plugins/evaluations/src/worker'
import {
  freezeStaleCompletions,
  hostContracts,
  livePlan,
  PROJECT,
  startEvaluations,
  type Ask
} from './helpers/evaluations-worker'
import { answered, reviewerChatHost, type FakeChat } from './helpers/reviewer-chat-host'

const MINUTE = 60_000
const UPLOAD_PART = 12_000
const CLEAN = JSON.stringify({ version: 1, findings: [] })
const contracts = hostContracts({ readOnlyChats: true })
let profile = ''

beforeEach(() => {
  // Only the clock is faked, so the worker and Git still run.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') })
  // The worker logs what the host refused or failed to answer.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  profile = mkdtempSync(join(tmpdir(), 'evaluations-live-'))
})
afterEach(() => {
  evaluations.dispose?.()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(profile, { recursive: true, force: true })
})

const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

const experimentAnswer = z.object({
  experiment: z.object({
    state: z.string(),
    stopReason: z.string().nullable(),
    planDigest: z.string(),
    done: z.number()
  }),
  results: z
    .object({
      arms: z.array(
        z.object({
          all: z.object({
            completed: z.number(),
            notRun: z.number(),
            incomplete: z.array(z.object({ reason: z.string(), count: z.number() })),
            recall: z.object({ count: z.number(), of: z.number() })
          })
        })
      )
    })
    .nullable(),
  unknownTimes: z.number(),
  cases: z.array(z.object({ taskId: z.string() }))
})

function comparison(ask: Ask) {
  const act = (input: Record<string, unknown>) =>
    ask('reviews.act', { projectKey: PROJECT, ...input })
  const added = async (plan: unknown) => {
    const text = JSON.stringify(plan)
    for (let index = 0; index * UPLOAD_PART < text.length; index += 1) {
      const part = text.slice(index * UPLOAD_PART, (index + 1) * UPLOAD_PART)
      await ask('datasets.upload', { projectKey: PROJECT, uploadId: 'plan', index, text: part })
    }
    return act({ action: 'add', uploadId: 'plan' })
  }
  const read = async (reviewId: string) =>
    experimentAnswer.parse(
      await ask('reviews.read', { projectKey: PROJECT, view: 'experiment', reviewId })
    )
  return {
    act,
    added,
    read,
    async begin(plan: unknown = livePlan()): Promise<string> {
      const { reviewId } = z.object({ reviewId: z.string() }).parse(await added(plan))
      const { planDigest } = (await read(reviewId)).experiment
      expect(await act({ action: 'approve', reviewId, planDigest })).toEqual({ ok: true })
      return reviewId
    },
    goOn: (reviewId: string) => act({ action: 'continue', reviewId }),
    async reviews(reviewId: string) {
      const { cases } = await read(reviewId)
      const answers = await Promise.all(
        cases.map(({ taskId }) =>
          ask('reviews.read', { projectKey: PROJECT, view: 'case', reviewId, taskId })
        )
      )
      return answers.flatMap(
        (answer) =>
          z
            .object({
              reviews: z.array(
                z.object({
                  outcome: z.string(),
                  reason: z.string().nullable(),
                  durationMs: z.number().nullable(),
                  spend: z.object({ micros: z.string() }).nullable()
                })
              )
            })
            .parse(answer).reviews
      )
    }
  }
}

async function open(read: (chat: FakeChat) => object) {
  const chatHost = reviewerChatHost(profile, read)
  const ask = await startEvaluations({ profile, contracts, chatHost })
  await freezeStaleCompletions(ask)
  return { chatHost, ...comparison(ask) }
}

/** Hidden tests may run only while no reviewer has a folder. */
async function hiddenTestsProblem(ask: Ask): Promise<string | null> {
  const { cases } = z
    .object({ cases: z.array(z.object({ caseKey: z.string(), revision: z.number() })) })
    .parse(await ask('datasets.read', { projectKey: PROJECT, view: 'list' }))
  const [item] = cases
  const answer = z
    .object({ problem: z.string().optional() })
    .parse(await ask('datasets.act', { projectKey: PROJECT, action: 'verify', ...item }))
  return answer.problem ?? null
}

it('counts every answer it can’t trust as incomplete, with its reason', async () => {
  const limited = (chat: FakeChat, endedBy: string) => ({
    ...answered(chat, CLEAN),
    state: 'ended',
    endedAt: new Date(chat.startedAt + MINUTE).toISOString(),
    limits: { ...answered(chat, CLEAN).limits, endedBy }
  })
  const reply = (chat: FakeChat, changes: object) => ({
    ...answered(chat, CLEAN),
    reply: { ...answered(chat, CLEAN).reply, ...changes }
  })
  const answers: [string, (chat: FakeChat) => object][] = [
    [
      'tools_not_limited',
      (chat) => ({ ...answered(chat, CLEAN), refusal: { code: 'x', reason: 'Bash' } })
    ],
    ['other_messages', (chat) => ({ ...answered(chat, CLEAN), hasOtherMessages: true })],
    ['spend_limit', (chat) => limited(chat, 'cost')],
    ['timed_out', (chat) => limited(chat, 'time')],
    ['app_closed', (chat) => limited(chat, 'app-closed')],
    ['asked_for_input', (chat) => ({ ...answered(chat, CLEAN), state: 'waiting' })],
    ['model_differs', (chat) => ({ ...answered(chat, CLEAN), model: 'another-model' })],
    ['no_report', (chat) => ({ ...answered(chat, CLEAN), state: 'ended', reply: null })],
    ['reply_cut', (chat) => reply(chat, { isComplete: false })],
    ['reply_too_long', (chat) => reply(chat, { text: 'x'.repeat(256 * 1024 + 1) })],
    ['unusable_report', (chat) => reply(chat, { text: `Here it is:\n${CLEAN}` })],
    ['time_unknown', (chat) => ({ ...reply(chat, { finishedAt: null }), limits: null })]
  ]
  // A clean report that is there before the reply must never count.
  const planted = new Set<FakeChat>()
  const { chatHost, begin, goOn, read, reviews } = await open((chat) => {
    if (!planted.has(chat)) {
      planted.add(chat)
      writeFileSync(join(chat.directory, 'review.json'), CLEAN)
    }
    return answers[chatHost.chats.indexOf(chat)]?.[1](chat) ?? answered(chat, CLEAN)
  })
  const reviewId = await begin(livePlan({ repeats: answers.length / 4 }))
  await goOn(reviewId)

  expect((await read(reviewId)).experiment).toMatchObject({ state: 'finished', done: 12 })
  const ended = await reviews(reviewId)
  expect(ended.map(({ reason }) => reason).toSorted()).toEqual(
    answers.map(([reason]) => reason).toSorted()
  )
  expect(new Set(ended.map(({ outcome }) => outcome))).toEqual(new Set(['incomplete']))
})

it('keeps an unknown time and an unknown cost unknown, and stops when the limit can’t be kept', async () => {
  const { begin, goOn, read, reviews } = await open((chat) => {
    const whole = answered(chat, CLEAN)
    return {
      ...whole,
      cost: { ...whole.cost, isComplete: false },
      reply: { ...whole.reply, finishedAt: null }
    }
  })
  const reviewId = await begin()
  await goOn(reviewId)

  const { experiment, unknownTimes } = await read(reviewId)
  expect(experiment).toMatchObject({ state: 'stopped', stopReason: 'budget_spend_unknown' })
  expect(unknownTimes).toBe(1)
  expect((await reviews(reviewId)).filter(({ outcome }) => outcome !== 'not-run')).toEqual([
    { outcome: 'completed', reason: null, durationMs: null, spend: null }
  ])
})

it('waits for a late cost, and takes a reply that was in time after the deadline', async () => {
  let isWorking = true
  let isPriced = false
  const { chatHost, begin, goOn, read, reviews } = await open((chat) => {
    const whole = answered(chat, CLEAN)
    if (chat.sessionId !== 'chat-1') {
      return { ...whole, state: 'working', reply: null }
    }
    return isWorking
      ? { ...whole, state: 'working', reply: null }
      : { ...whole, cost: { ...whole.cost, isComplete: isPriced } }
  })
  const reviewId = await begin()
  await goOn(reviewId)
  isWorking = false
  later(35_000)
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(0)

  isPriced = true
  later(11 * MINUTE)
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(1)
  expect(await reviews(reviewId)).toContainEqual({
    outcome: 'completed',
    reason: null,
    durationMs: 30_000,
    spend: expect.objectContaining({ micros: '250000' })
  })
  expect(chatHost.chats).toHaveLength(2)
})

it('finds the same chat again when Quirky quits between its start and saving it', async () => {
  const { chatHost, begin, goOn } = await open((chat) => answered(chat, CLEAN))
  const reviewId = await begin()
  chatHost.beforeAnswer = () => evaluations.dispose?.()
  await expect(goOn(reviewId)).rejects.toThrow('stale_generation')
  expect(chatHost.chats).toHaveLength(1)

  chatHost.beforeAnswer = () => {}
  const again = comparison(await startEvaluations({ profile, contracts, chatHost }))
  await again.goOn(reviewId)
  const { experiment, results } = await again.read(reviewId)
  expect(experiment).toMatchObject({ state: 'finished', done: 4 })
  expect(results?.arms.map(({ all }) => all.completed)).toEqual([2, 2])
  // The host refuses a repeat with other settings, so a fifth chat or a refusal would show here.
  expect(chatHost.chats).toHaveLength(4)
})

it('never calls a start that nobody confirmed not run, and keeps its folder while it may work', async () => {
  const { chatHost, begin, goOn, read, reviews } = await open((chat) => answered(chat, CLEAN))
  chatHost.beforeAnswer = () => {
    throw new Error('Launch outcome unknown')
  }
  const reviewId = await begin()
  await goOn(reviewId)
  later(11 * MINUTE)
  // It may have started just before the last request that was allowed, and then has its full time.
  await goOn(reviewId)
  expect(chatHost.chats).toHaveLength(1)
  expect(existsSync(chatHost.chats[0]?.directory ?? '')).toBe(true)
  expect((await read(reviewId)).experiment.done).toBe(0)

  later(15 * MINUTE)
  await goOn(reviewId)
  expect(existsSync(chatHost.chats[0]?.directory ?? '')).toBe(false)
  expect((await read(reviewId)).experiment.stopReason).toBe('budget_spend_unknown')
  expect(await reviews(reviewId)).toContainEqual({
    outcome: 'incomplete',
    reason: 'launch_unknown',
    durationMs: null,
    spend: null
  })
})

it('ends a stopped comparison only once its reviewer has stopped, and tests wait until then', async () => {
  const chatHost = reviewerChatHost(profile, (chat) => ({
    ...answered(chat, CLEAN),
    state: 'working',
    reply: null
  }))
  const ask = await startEvaluations({ profile, contracts, chatHost })
  await freezeStaleCompletions(ask)
  const { act, begin, goOn, read } = comparison(ask)
  const reviewId = await begin()
  await goOn(reviewId)
  chatHost.stop = () => {
    throw new Error('The chat could not be stopped.')
  }
  expect(await act({ action: 'stop', reviewId })).toEqual({ ok: true })
  expect((await read(reviewId)).experiment).toMatchObject({
    state: 'approved',
    stopReason: 'by_owner'
  })
  expect(await hiddenTestsProblem(ask)).toBe('participant_at_work')

  chatHost.stop = () => {}
  await goOn(reviewId)
  expect((await read(reviewId)).experiment).toMatchObject({ state: 'stopped', done: 1 })
  expect(chatHost.chats).toHaveLength(1)
  expect(await hiddenTestsProblem(ask)).toBeNull()
})

it('gives up on a host that no longer answers, well after the reviewer’s time', async () => {
  const { chatHost, begin, goOn, read, reviews } = await open(() => {
    throw new Error('No answer')
  })
  chatHost.stop = () => {
    throw new Error('No answer')
  }
  const reviewId = await begin()
  await goOn(reviewId)
  later(11 * MINUTE)
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(0)
  later(5 * MINUTE)
  await goOn(reviewId)
  expect(await reviews(reviewId)).toContainEqual({
    outcome: 'incomplete',
    reason: 'unverifiable',
    durationMs: null,
    spend: null
  })
  expect(existsSync(chatHost.chats[0]?.directory ?? '')).toBe(false)
})

it('refuses a plan that Quirky can’t run as written, and asks about access again on approval', async () => {
  const { chatHost, act, added, read } = await open((chat) => answered(chat, CLEAN))
  const { arms, budget } = livePlan()
  const withArms = (changes: object) =>
    livePlan({ arms: arms.map((arm) => ({ ...arm, ...changes })) })
  for (const [plan, problem] of [
    [withArms({ agent: 'codex' }), 'live_agent'],
    [withArms({ tools: ['Read', 'Grep', 'Glob', 'Bash'] }), 'live_tools'],
    [livePlan({ budget: { ...budget, maxSpend: { currency: 'EUR', micros: '5' } } }), 'live_budget']
  ] as const) {
    expect(await added(plan)).toMatchObject({ problem })
  }
  const skills = Array.from({ length: 3 }, (_, index) => ({
    name: `Skill ${index}`,
    revision: '1',
    text: 'x'.repeat(30_000)
  }))
  const { reviewId } = z.object({ reviewId: z.string() }).parse(await added(withArms({ skills })))
  const { planDigest } = (await read(reviewId)).experiment
  const approve = () => act({ action: 'approve', reviewId, planDigest })
  expect(await approve()).toMatchObject({ problem: 'brief_too_long' })

  chatHost.access = { ...chatHost.access, isolated: false, reason: 'Claude is too old.' }
  const refused = { problem: 'access_not_limited', detail: 'Claude is too old.' }
  expect(await approve()).toEqual(refused)
  expect(await added(livePlan())).toEqual(refused)

  chatHost.sessions.accessSupport = async () => {
    throw new Error('unsupported_contract')
  }
  expect(await added(livePlan())).toEqual({ problem: 'access_not_limited', detail: null })
  expect(chatHost.chats).toEqual([])
})
