import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { LoopCaller } from './loop-caller'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { budgetOf } from './loop-budget.test-support'
import { improve } from './loop-checkpoint.test-support'
import { createLoopDecisionOperations } from './loop-decision-operations'
import { closeHarnessDatabases, PASS } from './loop-driver.test-support'
import { recordOf } from './loop-history.test-support'
import {
  createLoopOwnerDecisions,
  proposeLoopDecision,
  type LoopDecisionExecutor
} from './loop-owner-decisions'
import { createPlannedLoop, type PlannedLoop } from './loop-planned-driver.test-support'
import { RESET_EXECUTOR } from './loop-reset-approval'
import { LoopService } from './loop-service'

afterEach(closeHarnessDatabases)

const LOOP = 'loop-1'
const PERSON: LoopCaller = { kind: 'desktop', paneKey: null, terminalHandle: null }
const FOLLOWS_ADVICE: Partial<LoopConfig> = {
  noProgress: false,
  referee: { version: 1, mode: 'act' }
}

type Options = {
  config?: Partial<LoopConfig>
  earlier?: PlannedLoop
  executor?: LoopDecisionExecutor
  /** What the agent does in each turn. */
  steps?: PlannedLoop['steps']
}

/** The real service, driver and database of a loop whose work gets nowhere. */
function host({ config, earlier, executor = RESET_EXECUTOR, steps = [] }: Options = {}) {
  const h = createPlannedLoop(
    { config: { resetApproval: 'ask', caps: { maxIterations: 9 }, ...config } },
    earlier
  )
  h.steps.push(...steps)
  const { database, store } = h
  const now = (): number => h.state.clock
  h.deps.propose = (loopId, proposal) => {
    proposeLoopDecision({ database, store, now }, loopId, proposal)
  }
  const ownerDecisions = createLoopOwnerDecisions({
    database,
    executors: { reset: executor },
    now
  })
  const service = new LoopService({
    store,
    runtime: h.runtime,
    driverDeps: h.deps,
    ownerDecisions,
    notify: () => undefined,
    now
  })
  const pending = () => service.get(LOOP)?.ownerDecisions?.pending
  const { decide } = createLoopDecisionOperations({
    service,
    store,
    ownerDecisions,
    races: { panesOf: () => [] },
    runtime: h.runtime
  })
  return {
    ...h,
    service,
    ownerDecisions,
    pending,
    steps: h.steps,
    taken: () => h.services.agents.changes(LOOP).map(({ step, state }) => `${step} ${state}`),
    advice: () => h.deps.referee?.records.list(LOOP).at(-1)?.record,
    /** A person starts or resumes it, and it works until it pauses. */
    run: async (): Promise<void> => {
      h.state.clock += 1
      await service.resume(LOOP, {}, PERSON)
      await vi.waitFor(() => expect(h.row().state).not.toBe('running'), { timeout: 10_000 })
    },
    answer: (answer: 'approve' | 'decline', caller = PERSON) =>
      decide({ loopId: LOOP, decisionId: pending()?.id ?? '', answer }, caller),
    /** The terminals it worked in, in order. */
    terminals: () => [...new Set(h.prompts.map(({ handle }) => handle))]
  }
}

describe('a plan whose next step is a fresh session', () => {
  it('asks first, then starts it once and charges it once', async () => {
    const h = host()
    await h.run()
    expect(h.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'ask-before-next',
      iterationsCompleted: 4
    })
    expect(h.pending()).toMatchObject({
      kind: 'reset',
      reason: expect.stringContaining('Nothing got better in the last 3 iterations'),
      evidenceIteration: { n: 4, attempt: 0 },
      preview: {
        files: [],
        keeps: expect.arrayContaining([expect.stringContaining('files')]),
        cannotUndo: [expect.stringContaining('conversation'), 'One fresh start']
      }
    })
    expect(h.pending()?.approvalBlocked).toBeUndefined()
    await expect(h.service.resume(LOOP, {}, PERSON)).rejects.toMatchObject({
      code: 'loop_decision_required'
    })

    await h.answer('approve')
    expect(h.row().state).toBe('paused')
    expect(h.taken()).toEqual([])
    expect(budgetOf(h).resets.used).toBe(0)

    await h.run()
    expect(h.taken()).toEqual(['reset done', 'new-approach done'])
    expect(h.prompts.map(({ handle }) => handle).slice(3, 5)).toEqual(['term-0', 'term-1'])
    expect(budgetOf(h).resets.used).toBe(1)
  })

  it('tells in the history of the loop how long either answer took', async () => {
    for (const [answer, state] of [
      ['approve', 'applied'],
      ['decline', 'declined']
    ] as const) {
      const h = host()
      await h.run()
      h.state.clock += 600_000
      await h.answer(answer)
      expect(recordOf(h).ownerDecisions).toMatchObject([
        { kind: 'reset', state, waitedMs: 600_000 }
      ])
    }
  })

  it('takes the next step of the plan after a no, and asks no more', async () => {
    const h = host({ config: { caps: { maxIterations: 12 } } })
    await h.run()
    await h.answer('decline')
    await h.run()
    expect(h.taken()).toEqual(['new-approach done', 'rotate done', 'new-approach done'])
    expect(h.row().pauseReason).toBe('cap-iterations')
  })

  it('asks again when work stalls after it got better', async () => {
    const h = host({ config: { adaptive: improve, caps: { maxIterations: 20 } } })
    h.tools.runCheck.mockImplementation(async () => ({
      ...PASS,
      stdoutTail: `${h.row().iterationsCompleted > 4 ? 50 : 100}\n`
    }))
    await h.run()
    const asked = h.pending()?.id
    await h.answer('decline')
    await h.run()
    expect(h.pending()?.kind).toBe('reset')
    expect(h.pending()?.id).not.toBe(asked)
  })

  it('starts the session the person agreed to when only low value had stopped the work', async () => {
    const says = () => ({
      kind: 'settled' as const,
      settledAt: 0,
      lastAssistantMessage: 'LOOP_APPROACH: retry the request'
    })
    const h = host({ steps: Array.from({ length: 9 }, () => says) })
    await h.run()
    await h.answer('approve')
    await h.run()
    expect(h.taken()[0]).toBe('reset done')
    expect(h.services.agents.changes(LOOP)[0]?.afterN).toBe(3)
  })

  /** Asks for one more check, which makes it another goal. */
  const changeGoal = async (h: ReturnType<typeof host>): Promise<void> => {
    const { adaptive } = h.row().config
    if (!adaptive) {
      throw new Error('the loop lost its goal')
    }
    const probe = { kind: 'command', command: 'pnpm typecheck', timeoutSeconds: 60 } as const
    await h.service.edit(LOOP, { adaptive: { ...adaptive, constraints: [{ id: 'types', probe }] } })
  }

  it('withdraws the question when the goal changes, and decides anew after a yes', async () => {
    const asked = host()
    await asked.run()
    await changeGoal(asked)
    expect(asked.service.get(LOOP)?.ownerDecisions).toMatchObject({
      last: { state: 'superseded' }
    })

    const agreed = host()
    await agreed.run()
    await agreed.answer('approve')
    await changeGoal(agreed)
    expect(agreed.service.get(LOOP)?.ownerDecisions).toMatchObject({
      last: { state: 'superseded' }
    })
    await agreed.run()
    expect(agreed.row().iterationsCompleted).toBeGreaterThan(4)
    expect(agreed.taken()).toEqual([])
    expect(agreed.pending()?.kind).toBe('reset')
  })

  it('keeps a yes through an edit that has nothing to do with it', async () => {
    const h = host()
    await h.run()
    await h.answer('approve')
    h.state.clock += 1
    await h.service.edit(LOOP, { name: 'Another name', caps: { maxIterations: 10 } })
    expect(h.service.get(LOOP)?.ownerDecisions).toMatchObject({ last: { state: 'applied' } })
    await h.run()
    expect(h.taken()[0]).toBe('reset done')
  })

  it('leaves a yes as it was once the session it allowed has worked', async () => {
    const h = host({ config: { caps: { maxIterations: 5 } } })
    await h.run()
    await h.answer('approve')
    await h.run()
    expect(h.taken()).toEqual(['reset done'])
    await changeGoal(h)
    expect(h.service.get(LOOP)?.ownerDecisions).toMatchObject({ last: { state: 'applied' } })
  })

  it('withdraws the question when the loop is stopped', async () => {
    const h = host()
    await h.run()
    await h.service.stop(LOOP, 'now')
    expect(h.service.get(LOOP)).toMatchObject({
      state: 'stopped',
      ownerDecisions: { last: { state: 'superseded' } }
    })
  })

  it('keeps a yes that the host was stopped right after', async () => {
    const before = host({ executor: { execute: () => new Promise(() => undefined) } })
    await before.run()
    void before.answer('approve')
    await vi.waitFor(() => expect(before.pending()).toBeUndefined())

    const h = host({ earlier: before })
    h.service.start()
    expect(h.service.get(LOOP)).toMatchObject({
      state: 'paused',
      ownerDecisions: { last: { kind: 'reset', state: 'unknown' } }
    })
    await h.run()
    expect(h.taken()[0]).toBe('reset done')
  })

  it("takes no answer from the loop's own agent", async () => {
    const h = host()
    await h.run()
    const asked = h.pending()
    const own: LoopCaller = { ...PERSON, kind: 'local-cli', paneKey: h.row().paneKey }
    for (const answer of ['approve', 'decline'] as const) {
      await expect(h.answer(answer, own)).rejects.toMatchObject({ code: 'loop_limit_refused' })
    }
    expect(h.pending()).toEqual(asked)
    await h.answer('approve')
    expect(h.service.get(LOOP)?.ownerDecisions).toMatchObject({ last: { state: 'applied' } })
    await expect(h.service.resume(LOOP, {}, own)).rejects.toMatchObject({
      code: 'loop_limit_refused'
    })
  })

  it('asks nothing without the setting', async () => {
    const h = host({ config: { resetApproval: undefined, caps: { maxIterations: 5 } } })
    await h.run()
    expect(h.taken()).toEqual(['reset done'])
    expect(h.service.get(LOOP)?.ownerDecisions).toBeUndefined()
  })
})

describe('progress advice to start afresh', () => {
  const adaptive = {
    ...FOLLOWS_ADVICE,
    agents: undefined,
    handoff: { version: 1, policy: 'adaptive' }
  } satisfies Partial<LoopConfig>

  it('waits for the answer, and is taken by the handoff once it is yes', async () => {
    const h = host({ config: adaptive })
    await h.run()
    expect(h.pending()?.reason).toContain('progress advice')
    expect(h.advice()).toMatchObject({
      recommendation: { action: 'reset' },
      veto: { reason: 'approval_missing' },
      effective: null
    })
    expect(budgetOf(h).resets.used).toBe(0)
    expect(h.terminals()).toHaveLength(1)
    const before = h.row().iterationsCompleted

    await h.answer('approve')
    h.store.updateLoop(LOOP, {
      config: { ...h.row().config, caps: { maxIterations: before + 1 } }
    })
    await h.run()
    expect(h.row().iterationsCompleted).toBe(before + 1)
    expect(budgetOf(h).resets.used).toBe(1)
    expect(h.deps.referee?.records.list(LOOP).find(({ n }) => n === before)?.record).toMatchObject({
      veto: null,
      effective: { action: 'reset' }
    })
    expect(new Set(h.prompts.slice(-2).map(({ handle }) => handle)).size).toBe(2)
  })

  it('works on in the same session after a no, and says why it stops again', async () => {
    const h = host({ config: { ...adaptive, caps: { maxIterations: 20 } } })
    await h.run()
    await h.answer('decline')
    for (const _resumed of ['once', 'twice']) {
      const before = h.row().iterationsCompleted
      await h.run()
      expect(h.pending()).toBeUndefined()
      expect(h.row()).toMatchObject({
        pauseReason: 'no-progress',
        pauseDetail: expect.stringContaining('you kept this session, and nothing got better since'),
        iterationsCompleted: before + 3
      })
    }
    expect(h.terminals()).toHaveLength(1)
    expect(budgetOf(h).resets.used).toBe(0)
  })

  it('keeps a stuck session that nothing may ask about', async () => {
    const h = host({
      config: { ...adaptive, referee: undefined, caps: { maxIterations: 6 } }
    })
    await h.run()
    expect(h.row()).toMatchObject({ pauseReason: 'cap-iterations', iterationsCompleted: 6 })
    expect(h.terminals()).toHaveLength(1)
  })

  it("asks through the plan when an adaptive handoff waits for the plan's step", async () => {
    const h = host({
      config: { handoff: adaptive.handoff, caps: { maxIterations: 9 } }
    })
    await h.run()
    expect(h.pending()?.kind).toBe('reset')
    expect(h.terminals()).toHaveLength(1)
    await h.answer('approve')
    await h.run()
    expect(h.taken()[0]).toBe('reset done')
  })

  it('charges for the session it allowed even when the first try fails to', async () => {
    const h = host({ config: adaptive })
    await h.run()
    await h.answer('approve')
    const charge = vi.spyOn(h.ledger, 'recordFreshStart').mockImplementationOnce(() => {
      throw new Error('the disk is full')
    })
    await h.run()
    expect(charge).toHaveBeenCalledTimes(1)
    expect(h.advice()).toMatchObject({ veto: { reason: 'approval_missing' }, effective: null })
    expect(h.terminals()).toHaveLength(1)

    await h.run()
    expect(budgetOf(h).resets.used).toBe(1)
    expect(h.terminals()).toHaveLength(2)
  })

  it('is filed as taken once the plan has started the session', async () => {
    const h = host({
      config: {
        ...FOLLOWS_ADVICE,
        agents: { ...TWO_AGENTS, exploration: 'new-approach', pool: [] }
      }
    })
    await h.run()
    expect(h.pending()?.kind).toBe('reset')
    const at = h.row().iterationsCompleted
    const filed = () =>
      h.deps.referee?.records.list(LOOP).find(({ n }) => n === at)?.record.effective ?? null
    expect(filed()).toBeNull()
    await h.answer('approve')
    await h.run()
    expect(h.taken()[0]).toBe('reset done')
    expect(filed()).not.toBeNull()
  })
})
