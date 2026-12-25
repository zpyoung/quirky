import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EvaluationWorkspaces } from '../../plugins/evaluations/src/dataset/evaluation-workspaces'
import evaluations from '../../plugins/evaluations/src/worker'
import {
  freezeFamily,
  freezeStaleCompletions,
  hostContracts,
  PROJECT,
  startEvaluations,
  type Ask
} from './helpers/evaluations-worker'
import { liveBehaviorPlan, livePlan, STALE_FINDING } from './helpers/live-comparison'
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
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + awakeMs)
  profile = mkdtempSync(join(tmpdir(), 'evaluations-live-'))
})
afterEach(() => {
  evaluations.dispose?.()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(profile, { recursive: true, force: true })
})

/** What the clocks show beyond the real time that passed. A sleep of the Mac moves only the date. */
let awakeMs = 0
const asleep = (ms: number) => vi.setSystemTime(Date.now() + ms)
function later(ms: number) {
  asleep(ms)
  awakeMs += ms
}
/** Someone looks again until a reviewer whose time is long up counts as gone. */
async function lookTwice<T>(look: () => Promise<T>): Promise<T> {
  await look()
  later(2 * MINUTE)
  return look()
}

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
  return { ask, chatHost, ...comparison(ask) }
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
      (chat) => ({
        ...answered(chat, CLEAN),
        refusal: { code: 'access_unsupported', reason: 'It had Bash.' }
      })
    ],
    ['other_messages', (chat) => ({ ...answered(chat, CLEAN), hasOtherMessages: true })],
    ['spend_limit', (chat) => limited(chat, 'cost')],
    ['timed_out', (chat) => limited(chat, 'time')],
    ['app_closed', (chat) => limited(chat, 'app-closed')],
    ['asked_for_input', (chat) => ({ ...answered(chat, CLEAN), state: 'waiting' })],
    ['model_differs', (chat) => reply(chat, { model: `${chat.request.model}-mini` })],
    ['no_report', (chat) => ({ ...answered(chat, CLEAN), state: 'ended', reply: null })],
    ['reply_cut', (chat) => reply(chat, { isComplete: false })],
    ['reply_too_long', (chat) => reply(chat, { text: 'x'.repeat(256 * 1024 + 1) })],
    ['unusable_report', (chat) => reply(chat, { text: `Here it is:\n${CLEAN}` })],
    ['time_unknown', (chat) => ({ ...reply(chat, { finishedAt: null }), limits: null })],
    ['prompt_not_delivered', (chat) => answered(chat, CLEAN)],
    ['model_differs', (chat) => reply(chat, { model: null })],
    ['unusable_report', (chat) => reply(chat, { text: `\`\`\`\n${CLEAN}\n\`\`\`` })],
    [
      'prompt_not_delivered',
      (chat) => ({
        ...answered(chat, CLEAN),
        undelivered: { operationId: chat.request.operationId, reason: 'It quit.' },
        reply: null
      })
    ],
    ['reply_failed', (chat) => reply(chat, { outcome: 'interrupted', isComplete: false })],
    ['model_differs', (chat) => reply(chat, { model: livePlan().arms[0]?.model.slice(0, -2) })],
    ['other_messages', (chat) => reply(chat, { operationId: 'another-start' })],
    ['reply_failed', (chat) => reply(chat, { outcome: 'failed', isComplete: false })],
    ['reply_failed', (chat) => ({ ...reply(chat, { outcome: 'running' }), state: 'ended' })],
    ['unverifiable', (chat) => reply(chat, { outcome: 'unknown' })],
    ['other_messages', (chat) => reply(chat, { operationId: null })],
    // Last, because its cost is unknown and nothing more would start.
    ['session_lost', () => ({ found: false })]
  ]
  // A clean report that is there before the reply must never count.
  const planted = new Set<FakeChat>()
  const { chatHost, begin, goOn, read, reviews } = await open((chat) => {
    if (!planted.has(chat)) {
      planted.add(chat)
      writeFileSync(join(chat.directory, 'review.json'), CLEAN)
    }
    const index = chatHost.chats.indexOf(chat)
    const answer = answers[index]?.[1](chat) ?? answered(chat, CLEAN)
    return 'cost' in answer
      ? { ...answer, cost: { ...answered(chat, CLEAN).cost, micros: index + 1 } }
      : answer
  })
  const atStart = answers.findIndex(([reason]) => reason === 'prompt_not_delivered')
  chatHost.promptDelivered = (chat) => chatHost.chats.indexOf(chat) !== atStart
  const reviewId = await begin(livePlan({ repeats: answers.length / 4 }))
  await goOn(reviewId)

  expect((await read(reviewId)).experiment).toMatchObject({ state: 'finished', done: 24 })
  const ended = await reviews(reviewId)
  // Each chat has a cost of its own, which tells whose reason it is.
  expect(new Set(ended.map(({ reason, spend }) => `${reason} ${spend?.micros}`))).toEqual(
    new Set(
      answers.map(
        ([reason], index) => `${reason} ${reason === 'session_lost' ? undefined : index + 1}`
      )
    )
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
  later(35_000)
  await goOn(reviewId)
  // The charge can still arrive, as it can for a reply with a time.
  expect((await read(reviewId)).experiment.done).toBe(0)
  later(30_000)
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
  await lookTwice(() => goOn(reviewId))
  expect(existsSync(chatHost.chats[0]?.directory ?? '')).toBe(false)
  expect((await read(reviewId)).experiment.stopReason).toBe('budget_spend_unknown')
  expect(await reviews(reviewId)).toContainEqual({
    outcome: 'incomplete',
    reason: 'launch_unknown',
    durationMs: null,
    spend: null
  })
})

const BEHAVIOR_FAMILY = 'listener-failure'

it('gives only the second reviewer the behaviour records, and keeps what both say the change does', async () => {
  const claim = { path: 'src/publish.js', line: 4, basis: 'observed', statement: 'It can throw.' }
  const chatHost = reviewerChatHost(profile, (chat) =>
    answered(chat, JSON.stringify({ version: 1, findings: [], claims: [claim] }))
  )
  const ask = await startEvaluations({ profile, contracts, chatHost })
  await freezeFamily(ask, BEHAVIOR_FAMILY, 'behavior')
  const { act, begin, goOn, read } = comparison(ask)
  const { startChat } = chatHost.sessions
  chatHost.sessions.startChat = async () => ({
    status: 'refused',
    code: 'launch_failed',
    reason: 'It cannot start.'
  })
  await goOn(await begin(liveBehaviorPlan()))
  chatHost.sessions.startChat = startChat
  const reviewId = await begin(liveBehaviorPlan())
  await goOn(reviewId)

  const { experiment, results } = await read(reviewId)
  expect(experiment).toMatchObject({ state: 'finished', done: 4 })
  expect(results?.arms.map(({ all }) => all.completed)).toEqual([2, 2])
  const prompts = chatHost.chats.map(({ request }) => request.prompt)
  const withRecords = prompts.filter((prompt) => prompt.includes('# Behaviour records'))
  expect(withRecords).toHaveLength(2)
  expect(
    withRecords.map((prompt) =>
      prompt.replace(/# Behaviour records\n[\s\S]*?\n(?=# The change\n)/, '')
    )
  ).toEqual(
    expect.arrayContaining(prompts.filter((prompt) => !prompt.includes('# Behaviour records')))
  )
  const nextClaim = async () =>
    z
      .object({ claims: z.object({ next: z.looseObject({ groupId: z.string() }).nullable() }) })
      .parse(await ask('reviews.read', { projectKey: PROJECT, view: 'undecided', reviewId })).claims
      .next
  expect(await nextClaim()).toMatchObject({ claim })
  for (let next = await nextClaim(); next; next = await nextClaim()) {
    const { groupId } = next
    const ruling = { correct: false, expectedIds: [], note: 'Read the code.' }
    expect(await act({ action: 'decide-claim', reviewId, groupId, ...ruling })).toEqual({
      ok: true
    })
  }
  expect(
    await ask('reviews.read', { projectKey: PROJECT, view: 'experiment', reviewId })
  ).toMatchObject({
    results: {
      // Nobody saw the cases when the first comparison was refused.
      earlierComparisons: 0,
      behavior: { paired: { addedCost: { micros: { value: 0 }, quality: 'estimated' } } }
    }
  })
})

it('keeps the folder of a start that nobody confirmed when its instructions changed since', async () => {
  const chatHost = reviewerChatHost(profile, (chat) => answered(chat, CLEAN))
  const ask = await startEvaluations({ profile, contracts, chatHost })
  await freezeFamily(ask, BEHAVIOR_FAMILY, 'behavior')
  const { begin, goOn, read, reviews } = comparison(ask)
  chatHost.beforeAnswer = () => {
    throw new Error('Launch outcome unknown')
  }
  const reviewId = await begin(liveBehaviorPlan())
  await goOn(reviewId)
  const db = new DatabaseSync(join(profile, 'evaluations.db'))
  db.exec(
    `UPDATE reviewer_reviews
     SET input = json_set(input, '$.text', json_set(input ->> '$.text', '$.brief', 'older') || '')
     WHERE state = 'running'`
  )
  db.close()
  chatHost.beforeAnswer = () => {}
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(0)
  expect(existsSync(chatHost.chats[0]?.directory ?? '')).toBe(true)

  later(26 * MINUTE)
  await lookTwice(() => goOn(reviewId))
  expect(chatHost.chats).toHaveLength(1)
  expect(await reviews(reviewId)).toContainEqual(
    expect.objectContaining({ outcome: 'incomplete', reason: 'launch_unknown' })
  )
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

it('starts no chat after a stop, also when it can’t tell whether one started', async () => {
  const { chatHost, act, begin, goOn, read, reviews } = await open((chat) => answered(chat, CLEAN))
  const { startChat } = chatHost.sessions
  chatHost.sessions.startChat = async () => {
    throw new Error('Launch outcome unknown')
  }
  const reviewId = await begin()
  await goOn(reviewId)
  chatHost.sessions.startChat = startChat
  await act({ action: 'stop', reviewId })
  expect((await read(reviewId)).experiment).toMatchObject({ state: 'approved', done: 0 })

  later(26 * MINUTE)
  await lookTwice(() => goOn(reviewId))
  expect(chatHost.chats).toEqual([])
  expect((await read(reviewId)).experiment).toMatchObject({
    state: 'stopped',
    stopReason: 'by_owner'
  })
  expect(await reviews(reviewId)).toContainEqual({
    outcome: 'incomplete',
    reason: 'launch_unknown',
    durationMs: null,
    spend: null
  })
})

it('saves a stop at once, and starts no chat in a folder that was being made', async () => {
  const { chatHost, act, begin, goOn, read } = await open((chat) => answered(chat, CLEAN))
  const { createFolder } = chatHost.workspaces
  const [asked, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  chatHost.workspaces.createFolder = async (input) => {
    asked.resolve()
    await held.promise
    return createFolder(input)
  }
  const reviewId = await begin()
  const pass = goOn(reviewId)
  await asked.promise
  const stop = act({ action: 'stop', reviewId })
  await vi.waitFor(async () =>
    expect((await read(reviewId)).experiment.stopReason).toBe('by_owner')
  )
  held.resolve()
  await pass
  expect(await stop).toEqual({ ok: true })
  expect((await read(reviewId)).experiment).toMatchObject({ state: 'stopped', done: 0 })
  expect(chatHost.chats).toEqual([])
})

it.each(['readChat', 'startChat', 'stop', 'createFolder'] as const)(
  'goes on after one %s that the host never answers',
  async (method) => {
    const { chatHost, begin, goOn, read } = await open((chat) => answered(chat, CLEAN))
    const port: Record<string, unknown> =
      method === 'createFolder' ? chatHost.workspaces : chatHost.sessions
    const answers = port[method]
    const asked = Promise.withResolvers<void>()
    port[method] = () => {
      port[method] = answers
      asked.resolve()
      return new Promise(() => {})
    }
    const reviewId = await begin()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() })
    const pass = goOn(reviewId)
    await asked.promise
    await vi.advanceTimersByTimeAsync(10_000)
    await pass
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    await vi.waitFor(async () => {
      await goOn(reviewId)
      expect((await read(reviewId)).experiment).toMatchObject({ state: 'finished', done: 4 })
    })
    expect(chatHost.chats).toHaveLength(4)
  }
)

it('ends the comparison when Quirky refuses a start, so no reviewer gets other cases', async () => {
  const { chatHost, begin, goOn, read, reviews } = await open((chat) => answered(chat, CLEAN))
  chatHost.sessions.startChat = async () => ({
    status: 'refused',
    code: 'access_unsupported',
    reason: 'Claude is too old.'
  })
  const reviewId = await begin()
  await goOn(reviewId)
  expect((await read(reviewId)).experiment).toMatchObject({
    state: 'stopped',
    stopReason: 'launch_refused',
    done: 1
  })
  expect((await reviews(reviewId)).map(({ reason }) => reason)).toContain('launch_refused')
})

it('doesn’t run a review whose material differs from the one before it', async () => {
  const { writeChange } = EvaluationWorkspaces.prototype
  let written = 0
  vi.spyOn(EvaluationWorkspaces.prototype, 'writeChange').mockImplementation(async function (
    this: EvaluationWorkspaces,
    id,
    name
  ) {
    written += 1
    return `${await writeChange.call(this, id, name)}${written === 2 ? '\n' : ''}`
  })
  const { chatHost, begin, goOn, read, reviews } = await open((chat) => answered(chat, CLEAN))
  const reviewId = await begin()
  await goOn(reviewId)
  expect((await read(reviewId)).experiment).toMatchObject({ state: 'finished', done: 4 })
  expect((await reviews(reviewId)).map(({ reason }) => reason).toSorted()).toEqual([
    'input_differs',
    null,
    null,
    null
  ])
  expect(chatHost.chats).toHaveLength(3)
})

it('waits for a chat whose state is unknown, and only gives up when its time is over', async () => {
  const { begin, goOn, read, reviews } = await open((chat) => ({
    ...answered(chat, CLEAN),
    state: 'unverifiable'
  }))
  const reviewId = await begin()
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(0)
  later(11 * MINUTE)
  await goOn(reviewId)
  expect(await reviews(reviewId)).toContainEqual(
    expect.objectContaining({ outcome: 'incomplete', reason: 'unverifiable' })
  )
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
  await lookTwice(() => goOn(reviewId))
  expect(await reviews(reviewId)).toContainEqual({
    outcome: 'incomplete',
    reason: 'unverifiable',
    durationMs: null,
    spend: null
  })
  expect(existsSync(chatHost.chats[0]?.directory ?? '')).toBe(false)
})

it('keeps asking a reviewer to stop when its folder is gone', async () => {
  const { ask, chatHost, begin, goOn, read, reviews } = await open((chat) => ({
    ...answered(chat, CLEAN),
    state: 'working',
    reply: null
  }))
  const reviewId = await begin()
  await goOn(reviewId)
  rmSync(chatHost.chats[0]?.directory ?? '', { recursive: true })
  chatHost.stop = () => {
    throw new Error('The chat could not be stopped.')
  }
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(0)
  expect(await hiddenTestsProblem(ask)).toBe('participant_at_work')

  chatHost.stop = () => {}
  await goOn(reviewId)
  expect(chatHost.chats[0]?.stops).toBe(1)
  expect(await reviews(reviewId)).toContainEqual(
    expect.objectContaining({ outcome: 'incomplete', reason: 'workspace_lost' })
  )
})

it('gives up on a report whose code can’t be read, well after the reviewer’s time', async () => {
  const { begin, goOn, read, reviews } = await open((chat) => {
    rmSync(join(chat.directory, 'repository', '.git'), { recursive: true, force: true })
    return answered(chat, JSON.stringify({ version: 1, findings: [STALE_FINDING] }))
  })
  const reviewId = await begin()
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(0)
  later(16 * MINUTE)
  await lookTwice(() => goOn(reviewId))
  expect(await reviews(reviewId)).toContainEqual(
    expect.objectContaining({ outcome: 'incomplete', reason: 'unverifiable' })
  )
})

it('lets hidden tests run once a reviewer that nobody follows any more must be gone', async () => {
  const { ask, begin, goOn } = await open((chat) => ({
    ...answered(chat, CLEAN),
    state: 'working',
    reply: null
  }))
  await goOn(await begin())
  later(14 * MINUTE)
  expect(await hiddenTestsProblem(ask)).toBe('participant_at_work')
  later(2 * MINUTE)
  expect(await lookTwice(() => hiddenTestsProblem(ask))).toBeNull()
})

it('runs no hidden tests just after the Mac slept, while the host still has to end the reviewer', async () => {
  const { ask, chatHost, begin, goOn, read } = await open((chat) => ({
    ...answered(chat, CLEAN),
    state: 'working',
    reply: null
  }))
  chatHost.stop = () => {
    throw new Error('The chat could not be stopped.')
  }
  const reviewId = await begin()
  await goOn(reviewId)
  asleep(60 * MINUTE)
  expect(await hiddenTestsProblem(ask)).toBe('participant_at_work')
  await goOn(reviewId)
  expect((await read(reviewId)).experiment.done).toBe(0)
  later(2 * MINUTE)
  expect(await hiddenTestsProblem(ask)).toBeNull()
})

it('takes a reply that was in time also when Quirky opens again much later', async () => {
  let isWorking = true
  const { chatHost, begin, goOn } = await open((chat) => ({
    ...answered(chat, CLEAN),
    ...(isWorking && { state: 'working', reply: null })
  }))
  const reviewId = await begin()
  await goOn(reviewId)
  evaluations.dispose?.()
  isWorking = false
  later(60 * MINUTE)
  const again = comparison(await startEvaluations({ profile, contracts, chatHost }))
  await again.goOn(reviewId)
  expect(await again.reviews(reviewId)).toContainEqual(
    expect.objectContaining({ outcome: 'completed', durationMs: 30_000 })
  )
  expect((await again.read(reviewId)).experiment).toMatchObject({ state: 'finished', done: 4 })
})

it('takes a reply whose model leaves out the size of its window', async () => {
  const { begin, goOn, read } = await open((chat) => {
    const whole = answered(chat, CLEAN)
    return { ...whole, reply: { ...whole.reply, model: 'a-model' } }
  })
  const arms = livePlan().arms.map((arm) => ({ ...arm, model: 'a-model[1m]' }))
  const reviewId = await begin(livePlan({ arms }))
  await goOn(reviewId)
  const { results } = await read(reviewId)
  expect(results?.arms.map(({ all }) => all.completed)).toEqual([2, 2])
})

it('deletes no unreadable cases while a reviewer may be at work in any project', async () => {
  const { ask, begin, goOn } = await open((chat) => ({
    ...answered(chat, CLEAN),
    state: 'working',
    reply: null
  }))
  await goOn(await begin())
  const db = new DatabaseSync(join(profile, 'evaluations.db'))
  db.exec(`INSERT INTO dataset_cases
    SELECT project_key, 'private', 1, digest, participant_digest, participant, facts, answers, 0,
      'draft', created_at FROM dataset_cases LIMIT 1`)
  db.close()
  const remove = () => ask('datasets.act', { projectKey: PROJECT, action: 'delete-unreadable' })

  expect(await remove()).toMatchObject({ problem: 'reviewer_at_work' })
  later(26 * MINUTE)
  expect(await lookTwice(remove)).toEqual({ ok: true })
})

it('refuses a plan that Quirky can’t run as written, and asks about access again on approval', async () => {
  const { chatHost, act, added, read } = await open((chat) => answered(chat, CLEAN))
  const { arms, budget } = livePlan()
  const withArms = (changes: object) =>
    livePlan({ arms: arms.map((arm) => ({ ...arm, ...changes })) })
  for (const [plan, problem] of [
    [withArms({ agent: 'codex' }), 'live_agent'],
    [withArms({ tools: ['Read', 'Grep', 'Glob', 'Bash'] }), 'live_tools'],
    [
      livePlan({ budget: { ...budget, maxSpend: { currency: 'EUR', micros: '24000000' } } }),
      'live_budget'
    ],
    [
      livePlan({ budget: { ...budget, maxSpend: { currency: 'USD', micros: '25000000000' } } }),
      'live_budget'
    ]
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
  expect(await approve()).toMatchObject({ problem: 'reviewer_brief_too_long' })

  chatHost.access = { ...chatHost.access, isolated: false, reason: 'Claude is too old.' }
  const refused = { problem: 'access_not_limited', detail: 'Claude is too old.' }
  expect(await approve()).toEqual(refused)
  expect(await added(livePlan())).toEqual(refused)

  chatHost.access = {
    ...chatHost.access,
    isolated: true,
    readOnlyTools: ['Read', 'Grep', 'Glob', 'Bash'],
    reason: null
  }
  expect(await approve()).toEqual({ problem: 'access_not_limited', detail: null })

  chatHost.sessions.accessSupport = async () => {
    throw new Error('unsupported_contract')
  }
  expect(await added(livePlan())).toEqual({ problem: 'access_not_limited', detail: null })

  evaluations.dispose?.()
  const older = comparison(await startEvaluations({ profile, chatHost }))
  expect(await older.act({ action: 'approve', reviewId, planDigest })).toMatchObject({
    problem: 'reviewers_not_held'
  })
  expect(chatHost.chats).toEqual([])
})
