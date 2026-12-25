import { afterEach, describe, expect, it } from 'vitest'
import { ENDED_LOOP_FILES_KEPT_MS } from './loop-checkpoints'
import {
  createTradeoffLoop,
  improve,
  removeCheckpointDirectories,
  tradingOff
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases } from './loop-driver.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const LOOP = 'loop-1'
const FOUR = [
  [90, 30],
  [80, 15],
  [70, 5],
  [75, 40]
] as const
const person = { kind: 'local-cli', paneKey: null, terminalHandle: null } as const

type Loop = ReturnType<typeof createTradeoffLoop>

async function ran(...args: Parameters<typeof createTradeoffLoop>): Promise<Loop> {
  const h = createTradeoffLoop(...args)
  await h.run()
  return h
}

const question = (h: Loop) => h.service.get(LOOP)?.resultQuestion

async function restore(h: Loop, checkpoint: number) {
  const { token } = await h.checkpoints.preview(LOOP, checkpoint)
  const paths = ['score.txt', 'time.txt']
  return h.checkpoints.apply(LOOP, { checkpoint, token, paths }, person)
}

describe('comparing the results of a loop on its host', () => {
  it.each(['git', 'folder'] as const)(
    'asks between results that trade quality for time in a %s workspace, and changes no file',
    async (kind) => {
      const h = await ran(FOUR, { kind })
      expect(question(h)).toEqual({ reason: 'choice_not_authorized', options: 3 })
      const compared = await h.comparison()
      expect(compared).toMatchObject({
        baseline: 1,
        current: 4,
        selection: { kind: 'ask', options: [1, 2, 3] }
      })
      expect(compared.results.map(({ standing }) => standing)).toEqual([
        'frontier',
        'frontier',
        'frontier',
        'dominated'
      ])
      // no ledger counts this fake agent's spending
      expect(compared.results.every(({ spendingIsKnown }) => !spendingIsKnown)).toBe(true)

      const { comparison } = await h.checkpoints.choose(LOOP, 2, person)
      expect(comparison?.selection).toEqual({
        kind: 'selected',
        checkpoint: 2,
        reason: 'user_choice'
      })
      expect(question(h)).toBeUndefined()
      expect(h.files()).toEqual(['75', '40'])
      expect(await restore(h, 2)).toMatchObject({ state: 'applied' })
      expect(h.files()).toEqual(['80', '15'])
      // nothing measured the workspace since its files moved
      expect((await h.comparison()).current).toBeNull()
    }
  )

  it('keeps a number nobody could read unknown, with the reason', async () => {
    const h = await ran([
      [80, 15],
      [90, 'no reading']
    ])
    const { results, selection } = await h.comparison()
    expect(results[1]).toMatchObject({
      standing: 'inconclusive',
      selectable: true,
      measures: {
        time: { value: null, readings: 0, reason: 'the metric command printed no reading' }
      }
    })
    expect(selection.kind).toBe('ask')
  })

  it('rejects a better score whose check failed as the target, the best and an option', async () => {
    const adaptive = {
      ...tradingOff({ target: 95 }),
      constraints: [
        {
          id: 'valid',
          probe: { kind: 'command' as const, command: 'valid', timeoutSeconds: 60 }
        }
      ]
    }
    const h = createTradeoffLoop([[90, 30]], {
      adaptive,
      work: [
        () => {
          h.workspace.write('score.txt', '99\n')
          h.workspace.write('valid.txt', 'no\n')
        }
      ]
    })
    await h.run()
    expect(h.row().state).toBe('paused')
    const { results, selection } = await h.comparison()
    expect(results[1]).toMatchObject({
      standing: 'infeasible',
      reasons: [{ code: 'constraint_failed', subject: 'check:valid' }]
    })
    expect(selection).toEqual({ kind: 'selected', checkpoint: 1, reason: 'only_candidate' })
    const { checkpoints } = await h.checkpoints.list(LOOP)
    expect(checkpoints.find(({ roles }) => roles.includes('best'))?.reference.checkpoint).toBe(1)
  })

  it('compares nothing for a loop without trade-offs', async () => {
    const h = await ran(FOUR, { adaptive: improve })
    expect(await h.checkpoints.list(LOOP)).not.toHaveProperty('comparison')
    expect(h.service.get(LOOP)).not.toHaveProperty('resultQuestion')
    await expect(h.checkpoints.choose(LOOP, 2, person)).rejects.toThrow('compares no results')
  })

  it('answers the question again after a new limit, from the readings it has', async () => {
    const h = await ran(FOUR)
    expect(question(h)?.options).toBe(3)
    const edited = await h.service.edit(LOOP, { adaptive: tradingOff({}, { limit: 20 }) })
    expect(edited.resultQuestion).toEqual({ reason: 'choice_not_authorized', options: 2 })
    expect((await h.comparison()).results[0]?.reasons).toEqual([
      { code: 'limit_failed', subject: 'time' }
    ])
  })

  it('asks again after a result is withdrawn, and only while the loop is stopped', async () => {
    const h = await ran(FOUR)
    expect(question(h)?.options).toBe(3)
    h.recording.checkpoints.withdraw(LOOP, 2, 'its result was not reproduced')
    expect(question(h)?.options).toBe(2)
    h.store.updateLoop(LOOP, { state: 'running', pauseReason: null })
    expect(question(h)).toBeUndefined()
  })
})

describe("a person's choice between results", () => {
  it("can't be made by the loop's own agent", async () => {
    const h = await ran(FOUR)
    const own = { ...person, paneKey: h.row().paneKey }
    await expect(h.checkpoints.choose(LOOP, 2, own)).rejects.toMatchObject({
      code: 'loop_limit_refused'
    })
    expect((await h.comparison()).choice).toBeNull()
  })

  it('needs a result that exists, passed its checks and still has its files', async () => {
    const h = await ran(FOUR, { adaptive: tradingOff({}, { limit: 35 }) })
    await expect(h.checkpoints.choose(LOOP, 9, person)).rejects.toThrow('has no checkpoint 9')
    await expect(h.checkpoints.choose(LOOP, 4, person)).rejects.toThrow(
      "Checkpoint 4 can't be chosen: Duration misses its limit"
    )
    const { tree } = h.recording.store.get(LOOP, 2) ?? {}
    h.workspace.git('update-ref', '-d', tree?.ref ?? '')
    await expect(h.checkpoints.choose(LOOP, 2, person)).rejects.toThrow(
      'its saved files are missing'
    )
    expect((await h.comparison()).selection).toMatchObject({ kind: 'ask', options: [1, 3] })
  })

  it('lapses without a new winner when a constraint is added', async () => {
    const h = await ran(FOUR)
    await h.checkpoints.choose(LOOP, 2, person)
    const lint = {
      id: 'lint',
      probe: { kind: 'command' as const, command: 'lint', timeoutSeconds: 60 }
    }
    const edited = await h.service.edit(LOOP, {
      adaptive: { ...tradingOff(), constraints: [lint] }
    })
    expect(edited.resultQuestion).toEqual({ reason: 'choice_no_longer_valid', options: 0 })
  })

  it('can be cleared after the goal is gone, but still not by the agent', async () => {
    const h = await ran(FOUR)
    await h.checkpoints.choose(LOOP, 2, person)
    await h.service.edit(LOOP, { adaptive: improve })
    expect(h.recording.checkpoints.hasChoice(LOOP)).toBe(true)
    await h.service.edit(LOOP, { adaptive: null })
    const own = { ...person, paneKey: h.row().paneKey }
    await expect(h.checkpoints.choose(LOOP, null, own)).rejects.toMatchObject({
      code: 'loop_limit_refused'
    })
    await h.checkpoints.choose(LOOP, null, person)
    expect(h.recording.checkpoints.hasChoice(LOOP)).toBe(false)
  })

  it('makes automatic recovery ask instead of moving the files', async () => {
    const h = await ran(FOUR.slice(0, 2), {
      policy: { recovery: 'automatic', explorationIterations: 1 }
    })
    await h.checkpoints.choose(LOOP, 2, person)
    await h.goOn([
      [70, 5],
      [60, 5],
      [50, 5]
    ])
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'checkpoint-recovery' })
    expect(h.recording.store.listRestores(LOOP)).toEqual([])
  })

  it('follows restored files that measure as well, also once they are judged again', async () => {
    const h = await ran(FOUR)
    await h.checkpoints.choose(LOOP, 2, person)
    await restore(h, 2)
    await h.goOn([[60, 60]])
    const { checkpoints } = await h.checkpoints.list(LOOP)
    const measured = checkpoints.find(({ restoredFrom }) => restoredFrom === 2)
    const again = h.recording.store.get(LOOP, measured?.reference.checkpoint ?? 0)
    if (!again) {
      throw new Error('the restored files were never measured')
    }
    expect(again.measures?.sameFilesAs).toBe(2)
    const decision = h.store.listDecisions(LOOP, 1).at(-1)
    if (!decision) {
      throw new Error('nothing was decided')
    }
    await h.recording.checkpoints.record(h.row(), {
      ...again,
      explanation: { ...decision.explanation, evidence: again.evidence },
      observations: h.store
        .listObservations(LOOP)
        .filter(({ seq }) => again.evidence.includes(seq)),
      protectedPathHits: [],
      uncheckedAttempt: false
    })
    expect(h.recording.store.get(LOOP, again.seq)?.measures?.sameFilesAs).toBe(2)
    expect((await h.comparison()).selection).toEqual({
      kind: 'selected',
      checkpoint: again.seq,
      reason: 'user_choice'
    })

    await h.service.stop(LOOP, 'now')
    h.state.clock += ENDED_LOOP_FILES_KEPT_MS + 1
    await h.recording.checkpoints.releaseEnded()
    expect((await h.comparison()).selection).toMatchObject({
      checkpoint: again.seq,
      reason: 'user_choice'
    })
  })
})

describe('the files of results a person may still want', () => {
  it('outlast more than twenty later results', async () => {
    const worse = Array.from({ length: 22 }, (_, index) => [60, 50 + index] as const)
    const h = await ran([...FOUR, ...worse])
    const { results, selection } = await h.comparison()
    expect(selection).toMatchObject({ kind: 'ask', options: [1, 2, 3] })
    expect(results.find(({ checkpoint }) => checkpoint === 4)?.reasons).toEqual([
      { code: 'withdrawn', subject: 'files_released' }
    ])
    await restore(h, 3)
    expect(h.files()).toEqual(['70', '5'])
  }, 60_000)

  it.each([
    ['git', 'full'],
    ['folder', 'partial']
  ] as const)(
    'keep only the choice a month after the end in a %s workspace',
    async (kind, kept) => {
      const h = await ran(FOUR, { kind })
      await h.checkpoints.choose(LOOP, 2, person)
      await h.service.stop(LOOP, 'now')
      h.state.clock += ENDED_LOOP_FILES_KEPT_MS + 1
      await h.recording.checkpoints.releaseEnded()
      const { checkpoints, comparison } = await h.checkpoints.list(LOOP)
      expect(checkpoints.map(({ recovery }) => recovery.state)).toEqual([
        'none',
        kept,
        'none',
        'none'
      ])
      expect(comparison?.selection).toMatchObject({ checkpoint: 2, reason: 'user_choice' })
      await restore(h, 2)
      expect(h.files()).toEqual(['80', '15'])
    }
  )

  it('are chosen whole or not at all while others are deleted', async () => {
    for (const isChosenFirst of [true, false]) {
      const h = await ran(FOUR.slice(0, 3))
      await h.service.stop(LOOP, 'now')
      h.state.clock += ENDED_LOOP_FILES_KEPT_MS + 1
      const { checkpoints } = h.recording
      const release = () => checkpoints.releaseEnded()
      const choose = () =>
        checkpoints.choose(LOOP, 2, person).then(
          () => 'chosen',
          (error: unknown) => String(error)
        )
      const [outcome] = isChosenFirst
        ? await Promise.all([choose(), release()])
        : await Promise.all([release(), choose()]).then(([, answer]) => [answer])
      const { recovery } = (await h.checkpoints.list(LOOP)).checkpoints[1] ?? {}
      if (isChosenFirst) {
        expect([outcome, recovery?.state]).toEqual(['chosen', 'full'])
      } else {
        expect(outcome).toContain('its files are no longer kept')
        expect(checkpoints.hasChoice(LOOP)).toBe(false)
      }
    }
  })
})
