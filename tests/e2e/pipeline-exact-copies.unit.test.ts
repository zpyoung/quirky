import { asSavedData, type HandoffResourceRef } from '@quirky/plugin-sdk/handoff'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '../../plugins/pipelines/src/store/pipelines-db'
import { BackgroundTickClock } from '../../plugins/pipelines/src/engine/background-tick-clock'
import { recoverRun } from '../../plugins/pipelines/src/engine/run-recovery-actions'
import { describeRunRecovery } from '../../plugins/pipelines/src/engine/run-recovery-state'
import { readStageWaitStatus } from '../../plugins/pipelines/src/engine/stage-wait-status'
import { HIDDEN_REPORT_ID } from '../../plugins/pipelines/src/engine/reviewer-report-id'
import { createFrozenInputs } from '../../plugins/pipelines/src/worker-frozen-inputs'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate,
  type Stage
} from './helpers/one-off-pipeline-run'

type Send = Parameters<typeof createFrozenInputs>[0]['requests']['send']
type Answer = Awaited<ReturnType<Send>>

const SALT = '5'.repeat(64)
const TEXT = 'Keep the limit at 40.\nAsk before raising it.'
const LABEL = 'Limits for the parser'
const COPY: HandoffResourceRef = {
  provider: 'quirky.project-resources',
  id: 'inp_1',
  revision: 'git:head:1',
  digest: sha256Hex(`${SALT}\0${TEXT}`),
  required: true
}
const OPTIONAL = { ...COPY, required: false }

const states = (value: Record<string, string>): Answer => ({
  available: true,
  result: { ok: true, value }
})
const holding = (text: string): Answer =>
  states({
    status: 'ok',
    revision: COPY.revision,
    digest: sha256Hex(`${SALT}\0${text}`),
    salt: SALT,
    label: LABEL,
    text
  })
const WITHDRAWN = states({ status: 'withdrawn' })
const OFF: Answer = { available: false, reason: 'not_enabled' }

afterEach(() => {
  vi.useRealTimers()
  closeOneOffPipelineRuns()
})

/** A run that asks for its copies as the shipped worker does. */
function createCopyRun() {
  const f = new OneOffPipelineRun()
  const send = vi.fn<Send>(async () => holding(TEXT))
  Object.assign(f.sources, createFrozenInputs({ requests: { send } }))
  const cards: string[] = []
  const { requestDecision } = f.scope
  f.scope.requestDecision = (project, request) => {
    cards.push(request.body)
    return requestDecision(project, request)
  }
  const keepsText = () =>
    JSON.stringify(
      f.db.db.prepare('SELECT payload_json, result_json FROM effect_receipts').all()
    ).includes('Keep the limit at 40.')
  return { f, send, cards, keepsText }
}

async function recoveryOf(f: OneOffPipelineRun) {
  return describeRunRecovery(f.runs, f.run, {
    caller: 'desktop',
    wait: await readStageWaitStatus(f.scope, f.run),
    clock: new BackgroundTickClock(0),
    nowMs: f.nowMs
  })
}

/** What **Check again** does to the only thing the run waits on. */
async function checkAgain(f: OneOffPipelineRun) {
  const [item] = (await recoveryOf(f)).items
  if (!item) {
    throw new Error('The run waits on nothing')
  }
  const { runs, engine, scope, guard, runId } = f
  const { id: itemId, version } = item
  return recoverRun(
    { runs, engine, scope, clock: new BackgroundTickClock(0), guard, caller: 'desktop' },
    projectKey,
    { runId, itemId, version, action: 'reconcile' }
  )
}

/** Workstreams never gets the next card, or only its reply is lost. */
function loseNextCard({ scope }: OneOffPipelineRun, lost: 'card' | 'reply') {
  const { requestDecision } = scope
  const kept: { decisionId?: string } = {}
  scope.requestDecision = async (...args) => {
    scope.requestDecision = requestDecision
    if (lost === 'reply') {
      const filed = await requestDecision(...args)
      kept.decisionId = filed.status === 'filed' ? filed.decisionId : undefined
    }
    throw new Error('timed out')
  }
  return kept
}

const withCopies = (...resources: HandoffResourceRef[]): Partial<Stage> => ({
  handoff: { policy: 'clean', resources },
  gate: { ...shellGate, attempts: 5 }
})

/** Its second agent may have started, because only the answer to that start was lost. */
async function startUnheard(copy: HandoffResourceRef) {
  const run = createCopyRun()
  await run.f.start(withCopies(copy))
  run.f.output = 'one failure'
  await run.f.handOver(0)
  await run.f.tickWithLostReply()
  expect(run.f.starts).toHaveLength(2)
  expect(run.keepsText()).toBe(true)
  return run
}

describe('the exact copies a stage names', () => {
  it('reach each new agent, and are asked for before every start', async () => {
    const { f, send } = createCopyRun()
    await f.start(withCopies(COPY))
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()

    expect(f.starts).toHaveLength(2)
    for (const { prompt } of f.starts) {
      expect(prompt).toContain(`"${LABEL}"`)
      expect(prompt).toContain(asSavedData(TEXT))
      expect(prompt).not.toContain(SALT)
    }
    const { provider, id, revision, digest } = COPY
    const use = { kind: 'pipeline-run', placeId: f.runId, name: 'Fix' }
    const request = {
      pluginKey: provider,
      name: 'inputs.open',
      version: 1,
      projectKey,
      input: { id, revision, digest, use }
    }
    expect(send.mock.calls).toEqual([[request], [request]])
  })

  it.each<[string, () => Promise<Answer>, string, string]>([
    ['withdrawn', async () => WITHDRAWN, 'grant_withdrawn', 'Exact copy 2 is no longer allowed.'],
    ['expired', async () => states({ status: 'expired' }), 'expired', 'Exact copy 2 has expired.'],
    ['deleted', async () => states({ status: 'deleted' }), 'deleted', 'Exact copy 2 was deleted.'],
    [
      'answered with newer text',
      async () => holding('Raise it to 50.'),
      'content_changed',
      "Exact copy 2 doesn't match what was approved."
    ],
    [
      'missing',
      async () => states({ status: 'missing' }),
      'content_unavailable',
      "Exact copy 2 isn't available."
    ],
    [
      'owned by a plugin that is off',
      async () => OFF,
      'grant_unknown',
      "Quirky couldn't confirm that exact copy 2 is allowed."
    ],
    [
      'refused by the host',
      async () => {
        throw new Error('scope_denied')
      },
      'grant_unknown',
      "Quirky couldn't confirm that exact copy 2 is allowed."
    ]
  ])(
    'ask the owner when a required one is %s, and are left out when it is optional',
    async (_, answer, reason, said) => {
      const required = createCopyRun()
      required.send.mockImplementation(answer)
      await required.f.start(withCopies({ ...OPTIONAL, id: 'inp_0' }, COPY))
      expect(required.f.starts).toEqual([])
      expect(required.cards).toEqual([`No new agent was started on Build.\n${said}`])

      const optional = createCopyRun()
      optional.send.mockImplementation(answer)
      await optional.f.start(withCopies(OPTIONAL))
      expect(optional.f.starts).toHaveLength(1)
      expect(optional.f.starts[0]?.prompt).not.toMatch(/Keep the limit|Raise it/)
      expect(optional.f.attempts[0]?.handoff?.audit.withheld).toContainEqual({
        id: 'resource-0',
        reason
      })
    }
  )

  it.each<[string, Stage['gate'], boolean]>([
    ['a reviewer', { kind: 'reviewer' }, true],
    ['a check without a verdict', shellGate, false]
  ])('reach %s unchanged when they quote the place of its ID', async (_, gate, getsId) => {
    const text = `const PLACE = '${HIDDEN_REPORT_ID}'\nexport { PLACE }`
    const copy = { ...COPY, digest: sha256Hex(`${SALT}\0${text}`) }
    const { f, send } = createCopyRun()
    send.mockResolvedValue(holding(text))
    await f.start({
      gate,
      rounds: {
        mode: 'check-then-fix',
        max: 1,
        check: { prompt: 'Review it.', handoff: { policy: 'clean', resources: [copy] } },
        fix: {}
      }
    })
    const [review] = f.starts
    expect(review).toMatchObject({ role: 'check' })
    const [before = '', after = '', ...more] = review?.prompt.split(asSavedData(text)) ?? []
    expect(more).toEqual([])
    expect(`${before}${after}`).not.toContain(HIDDEN_REPORT_ID)
    expect(/"handoffId":"rvr_[0-9a-f]{32}"/.test(`${before}${after}`)).toBe(getsId)
  })

  it('are not waited for longer than five seconds', async () => {
    vi.useFakeTimers()
    const { readResource } = createFrozenInputs({
      requests: { send: () => new Promise(() => {}) }
    })
    const settled = vi.fn()
    const run = { projectKey, runId: 'run-1', pipelineName: 'Fix' }
    void readResource?.(COPY, { run, memberKey: 'primary' }).catch(settled)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalled()
  })

  it('are asked of nobody without copies, or when another provider owns them', async () => {
    const none = createCopyRun()
    await none.f.start(withCopies())
    expect(none.f.starts).toHaveLength(1)

    const other = createCopyRun()
    await other.f.start(withCopies({ ...COPY, provider: 'example.resources' }))
    expect(other.f.starts).toEqual([])
    expect([...none.send.mock.calls, ...other.send.mock.calls]).toEqual([])
  })
})

describe('a start with an exact copy whose reply was lost', () => {
  it('is repeated unchanged while the copy is still allowed', async () => {
    const { f, keepsText } = await startUnheard(COPY)
    await f.tick()
    expect(f.starts[2]).toEqual(f.starts[1])
    expect(f.stage.sessions).toHaveLength(2)
    expect(keepsText()).toBe(false)
    f.output = ''
    expect((await f.handOver(1)).outcome).toBe('passed')
  })

  it.each(['withdrawn', 'expired', 'deleted', 'mismatch'])(
    'is not sent again once the copy is %s, and asks the owner once',
    async (status) => {
      const { f, send, cards, keepsText } = await startUnheard(OPTIONAL)
      send.mockResolvedValue(states({ status }))
      await f.tick()
      await f.tick()
      expect(f.starts).toHaveLength(2)
      expect(keepsText()).toBe(false)
      expect(f.pendingDecision).toMatchObject({
        kind: 'handoff-paused',
        degradedReasons: ['start_not_confirmed']
      })
      expect(cards).toEqual([expect.stringContaining("can't be used any more")])

      await f.answer('try-again')
      expect(f.starts).toHaveLength(3)
      expect(f.starts[2]?.operationId).not.toBe(f.starts[1]?.operationId)
      expect(f.starts[2]?.prompt).not.toContain('Keep the limit at 40.')
      expect((await f.handOver(1)).outcome).toBe('stale-discarded')
    }
  )

  it('pauses again after the owner tries again when the stage requires the copy', async () => {
    const { f, send, cards } = await startUnheard(COPY)
    send.mockResolvedValue(WITHDRAWN)
    await f.tick()
    await f.answer('try-again')
    expect(f.starts).toHaveLength(2)
    expect(f.pendingDecision?.degradedReasons).toEqual(['required_grant_withdrawn'])
    expect(cards.at(-1)).toContain('Exact copy 1 is no longer allowed.')
  })

  it('counts a try that could not ask for the copy, and keeps the text until the owner answers', async () => {
    const { f, send, keepsText } = await startUnheard(COPY)
    send.mockResolvedValue(OFF)
    for (let tick = 0; tick < 3; tick += 1) {
      await f.tick()
    }
    expect(f.pendingDecision).toBeUndefined()
    await f.tick()
    expect(f.pendingDecision?.degradedReasons).toEqual(['start_not_confirmed'])
    expect(f.starts).toHaveLength(2)
    expect(keepsText()).toBe(true)

    send.mockResolvedValue(holding(TEXT))
    await f.answer('try-again')
    expect(f.starts).toHaveLength(4)
    expect(f.starts[2]).toEqual(f.starts[1])
    expect(f.starts[3]?.operationId).not.toBe(f.starts[1]?.operationId)
  })

  it.each([
    ['withdrawn', WITHDRAWN],
    ['not answered for', OFF]
  ])('is not confirmed by a report while the copy is %s', async (_, answer) => {
    const { f, send, keepsText } = await startUnheard(COPY)
    send.mockResolvedValue(answer)
    await expect(f.handOver(1)).rejects.toThrow('stage_worker_unconfirmed')
    expect(f.starts).toHaveLength(2)
    expect(f.pendingDecision).toBeUndefined()
    expect(keepsText()).toBe(true)
  })

  it('is not called asked while the copy is not answered for', async () => {
    const { f, send } = await startUnheard(COPY)
    expect((await recoveryOf(f)).items).toMatchObject([
      { cause: 'launch_unconfirmed', tries: { used: 1 } }
    ])
    send.mockResolvedValue(OFF)
    await f.tick()
    const { items } = await recoveryOf(f)
    expect(items).toMatchObject([{ cause: 'launch_copies_unconfirmed', tries: { used: 2 } }])
    expect(items[0]?.text).toContain('Check that Project Resources is on')

    send.mockResolvedValue(holding(TEXT))
    f.scope.startWorker = async () => {
      throw new Error('outcome unknown')
    }
    await f.tick()
    expect((await recoveryOf(f)).items).toMatchObject([{ cause: 'launch_unconfirmed' }])
  })

  it('says on the card that its agent has reported', async () => {
    const { f, send, cards } = await startUnheard(COPY)
    send.mockResolvedValue(WITHDRAWN)
    await expect(f.handOver(1)).rejects.toThrow('stage_worker_unconfirmed')
    await f.tick()
    expect(cards).toEqual([expect.stringContaining('An agent there has reported')])
  })

  it('has its text erased when the card about it only arrives the second time', async () => {
    const { f, send, keepsText } = await startUnheard(COPY)
    send.mockResolvedValue(WITHDRAWN)
    loseNextCard(f, 'card')
    await f.tick()
    expect(f.pendingDecision).toBeUndefined()
    expect(keepsText()).toBe(true)
    await f.tick()
    expect(f.pendingDecision?.degradedReasons).toEqual(['start_not_confirmed'])
    expect(keepsText()).toBe(false)
  })

  it('is not sent for a run that was stopped while the copy was asked for', async () => {
    const { f, send, cards } = await startUnheard(COPY)
    send.mockImplementationOnce(async () => {
      await f.engine.stopRun(projectKey, f.runId)
      return holding(TEXT)
    })
    await f.tick()
    expect(f.run.status).toBe('stopped')
    expect(f.starts).toHaveLength(2)
    expect(cards).toEqual([])
  })
})

describe('an unheard start of an earlier stage with an exact copy', () => {
  /** Build is current and needs its first agent, and nobody heard of the one on Review. */
  async function acceptUnheardReview(answer: Answer) {
    const run = createCopyRun()
    const { f, send, cards } = run
    const { startWorker } = f.scope
    f.scope.startWorker = async (project, request) => {
      await startWorker(project, request)
      throw new Error('outcome unknown')
    }
    await f.start({}, undefined, [
      {
        id: 'review',
        name: 'Review',
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: 1,
          check: { prompt: 'Review it.', handoff: { policy: 'clean', resources: [COPY] } },
          fix: {}
        }
      }
    ])
    // the owner's own verdict needs no agent, so it can move a stage on past one.
    await f.reject(null, 'Not good enough.')
    cards.length = 0
    f.scope.startWorker = startWorker
    send.mockResolvedValue(answer)
    return run
  }

  it('is told to the owner before the next stage goes on without its agent', async () => {
    const { f, cards, keepsText } = await acceptUnheardReview(WITHDRAWN)
    await f.answer('accept')

    expect(f.run.currentStageId).toBe('build')
    expect(f.starts).toHaveLength(1)
    expect(keepsText()).toBe(false)
    expect(cards).toEqual([expect.stringContaining('an agent started on Review.')])
    expect(await recoveryOf(f)).toMatchObject({
      conversation: { state: 'unconfirmed', sessionId: null },
      items: [
        {
          cause: 'earlier_start_not_confirmed',
          subject: { kind: 'stage-launch', id: 'review' },
          attempt: 1,
          decisionId: f.pendingDecision?.decisionId
        }
      ]
    })
    await f.tick()
    expect(f.starts).toHaveLength(1)

    f.workstreams.settleDecision({
      scopeId: f.run.scopeId,
      decisionId: f.pendingDecision?.decisionId ?? '',
      optionId: 'try-again',
      text: null,
      settledBy: 'owner'
    })
    expect(await checkAgain(f)).toMatchObject({ status: 'applied' })
    expect(f.pendingDecision).toBeUndefined()
    await f.tick()
    expect(f.starts.at(-1)?.prompt).not.toContain('Keep the limit at 40.')
    expect(f.stage.sessions).toHaveLength(1)
    expect(await recoveryOf(f)).toMatchObject({ conversation: { state: 'bound' }, items: [] })
  })

  it('is asked about once although the card first got lost', async () => {
    const { f, cards, keepsText } = await acceptUnheardReview(WITHDRAWN)
    loseNextCard(f, 'card')
    await f.answer('accept')
    expect(f.pendingDecision).toBeUndefined()

    await f.tick()
    expect(cards).toHaveLength(1)
    expect(keepsText()).toBe(false)
    await f.answer('try-again')
    expect(cards).toHaveLength(1)
    expect(f.stage.sessions).toHaveLength(1)
  })

  it('is asked about once although its answer came before the reply to the card', async () => {
    const { f, cards, keepsText } = await acceptUnheardReview(WITHDRAWN)
    const kept = loseNextCard(f, 'reply')
    await f.answer('accept')
    expect(f.pendingDecision).toBeUndefined()
    f.workstreams.settleDecision({
      scopeId: f.run.scopeId,
      decisionId: kept.decisionId ?? '',
      optionId: 'try-again',
      text: null,
      settledBy: 'owner'
    })
    await f.tick()
    expect(cards).toHaveLength(1)
    expect(keepsText()).toBe(false)
    expect(f.stage.sessions).toHaveLength(1)
  })

  it('names Project Resources while it does not answer, and asks the owner after five tries', async () => {
    const { f, send, cards, keepsText } = await acceptUnheardReview(OFF)
    await f.answer('accept')
    expect(await recoveryOf(f)).toMatchObject({
      conversation: { state: 'unconfirmed' },
      items: [
        {
          cause: 'launch_copies_unconfirmed',
          subject: { kind: 'stage-launch', id: 'review' },
          tries: { used: 1, limit: 5 }
        }
      ]
    })
    await checkAgain(f)
    await f.tick()
    await f.tick()
    expect((await recoveryOf(f)).items).toMatchObject([{ tries: { used: 4, limit: 5 } }])
    expect(cards).toEqual([])
    await f.tick()
    expect(cards).toEqual([expect.stringMatching(/tried 5 times.* on Review\./)])
    expect((await recoveryOf(f)).items).toMatchObject([
      { cause: 'earlier_start_not_confirmed', subject: { id: 'review' } }
    ])
    expect(f.starts).toHaveLength(1)
    expect(keepsText()).toBe(true)

    send.mockResolvedValue(holding(TEXT))
    await f.answer('try-again')
    // the agent on Review is looked for once more, and then Build gets its own.
    expect(f.starts[1]).toEqual(f.starts[0])
    expect(f.starts).toHaveLength(3)
    expect(f.stage.sessions).toHaveLength(1)
    expect(keepsText()).toBe(false)
  })

  it('goes on by itself once the copy is confirmed again', async () => {
    const { f, send, cards } = await acceptUnheardReview(OFF)
    await f.answer('accept')
    send.mockResolvedValue(holding(TEXT))
    await f.tick()
    expect(f.starts[1]).toEqual(f.starts[0])
    expect(f.stage.sessions).toHaveLength(1)
    expect(cards).toEqual([])
  })
})
