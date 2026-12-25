import { afterEach, describe, expect, it } from 'vitest'
import type { RefereeProgress } from '../../packages/plugin-sdk/referee'
import {
  createTradeoffLoop,
  removeCheckpointDirectories,
  tradingOff
} from './loop-checkpoint.test-support'
import { LoopCheckpointStore } from './loop-checkpoint-store'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { workspaceInput } from './loop-workspace-input'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const LOOP = 'loop-1'
const person = { kind: 'local-cli', paneKey: null, terminalHandle: null } as const
const advise = { referee: { version: 1, mode: 'advise' } } as const

type Loop = ReturnType<typeof createTradeoffLoop>

async function ran(...args: Parameters<typeof createTradeoffLoop>): Promise<Loop> {
  const h = createTradeoffLoop(...args)
  await h.run()
  return h
}

const records = (h: Loop) => (h.deps.referee?.records.list(LOOP) ?? []).map(({ record }) => record)

/** How each iteration after the first was judged; null where nothing was filed. */
const judged = (h: Loop): (RefereeProgress | null)[] =>
  records(h).map(({ outcome }) => outcome?.progress ?? null)

describe('progress advice on a loop that compares several numbers', () => {
  it.each(['git', 'folder'] as const)(
    'reads each result as the comparison ranks it in a %s workspace',
    async (kind) => {
      const h = await ran(
        [
          [80, 60],
          [82, 50],
          [90, 70],
          [81, 60],
          [82, 50],
          [82, 51],
          [95, 40],
          [95, 'no reading'],
          [96, 30]
        ],
        { kind, config: advise }
      )
      expect(judged(h)).toEqual(['unknown', 'worse', 'none', 'none', 'gain', 'unknown', 'gain'])
    }
  )

  it('calls neither a trade nor readings that overlap a gain or a stall', async () => {
    let taken = 0
    const h = await ran(
      [
        [80, 60],
        [90, 70],
        [70, 50],
        [100, 80],
        [60, 40]
      ],
      { config: { ...advise, handoff: { version: 1, policy: 'adaptive' } } }
    )
    expect(judged(h)).toEqual(['unknown', 'unknown', null])
    expect(records(h).every(({ recommendation }) => recommendation?.action === 'continue')).toBe(
      true
    )
    const noisy = await ran(
      [
        [80, 60],
        [84, 60],
        [84, 59],
        [90, 58]
      ],
      {
        config: advise,
        // the two readings of each result are 20 apart
        measure: (command) => (command === 'score' ? String(80 + (taken++ % 2) * 20) : undefined)
      }
    )
    expect(judged(noisy)).toEqual(['unknown', null])
  })

  it('keeps the session through a trade and replaces it once a result is worse', async () => {
    const h = await ran(
      [
        [80, 60],
        [70, 50],
        [69, 65],
        [95, 30]
      ],
      { config: { handoff: { version: 1, policy: 'adaptive' } } }
    )
    const reasons = h.deps.handoffs.records.list(LOOP).map(({ manifest }) => manifest.policy.reason)
    expect(reasons).toEqual(['first_attempt', 'making_progress', 'no_progress'])
  })

  it('never counts a result over its limit as a gain', async () => {
    const h = await ran(
      [
        [80, 60],
        [82, 50],
        [95, 90],
        [96, 40],
        [97, 30]
      ],
      { adaptive: tradingOff({}, { limit: 70 }), config: advise }
    )
    expect(judged(h)).toEqual(['worse', 'gain', 'gain'])
  })

  it('judges old results the same once their files are gone', async () => {
    const worse = Array.from({ length: 22 }, (_, index) => [60, 70 + index * 3] as const)
    const h = await ran([[80, 60], [90, 50], ...worse], { config: advise })
    expect(new Set(judged(h).slice(0, -1))).toEqual(new Set(['worse']))
  })

  it.each([
    ['saved', null],
    ['never saved', 'the workspace is a subfolder of its git repository']
  ])(
    'remembers the best of more results than it can compare, their files %s',
    async (_, reason) => {
      const h = await ran([
        [80, 60],
        [90, 50],
        [70, 70]
      ])
      const store = new LoopCheckpointStore(h.database)
      const measured = store.list(LOOP)
      // the rows the run filed are dropped with the oldest, so only these copies count
      const add = (result: 0 | 1 | 2, n: number) => {
        const row = measured[result]
        if (!row) {
          throw new Error('a result was not recorded')
        }
        return store.add(LOOP, {
          ...row,
          input: workspaceInput({ tree: `tree-${n}` }, null),
          iteration: { n, attempt: 1 },
          unsavedReason: reason
        })
      }
      const baseline = add(0, 10)
      const best = add(1, 11)
      for (let n = 12; n < 222; n += 1) {
        add(2, n)
      }
      const latest = add(0, 222)
      const kept = [baseline, best, ...store.list(LOOP).slice(-20)].map(({ seq }) => seq)
      store.release(LOOP, new Set(kept))

      const compared = h.recording.checkpoints.comparedProgress(h.row())
      expect(compared?.isBeaten(latest.seq, best.seq)).toBe(true)
      expect(compared?.after({ n: 222, attempt: 1 })).toBe('regression')
    }
  )

  it('goes back only to a result that beats the latest one, and never over a choice', async () => {
    const act = {
      policy: { recovery: 'automatic', explorationIterations: 100 },
      config: { referee: { version: 1, mode: 'act' } }
    } as const
    const worse = [
      [90, 50],
      [70, 60],
      [69, 65],
      [68, 70],
      [67, 75]
    ] as const
    const back = await ran([[80, 60], ...worse], act)
    expect(back.recording.store.listRestores(LOOP)).toMatchObject([
      { checkpoint: 2, state: 'applied', trigger: 'automatic' }
    ])

    const traded = await ran(
      [
        [80, 60],
        [90, 50],
        [70, 40],
        [69, 30],
        [68, 20],
        [67, 10]
      ],
      act
    )
    expect(traded.recording.store.listRestores(LOOP)).toEqual([])
    expect(traded.row()).toMatchObject({ pauseReason: 'cap-iterations', iterationsCompleted: 5 })

    const chosen = await ran([[80, 60], ...worse.slice(0, 2)], act)
    await chosen.checkpoints.choose(LOOP, 2, person)
    await chosen.goOn(worse.slice(2))
    expect(chosen.recording.store.listRestores(LOOP)).toEqual([])
    expect(chosen.files()).toEqual(['67', '75'])
  })

  it('files how advice turned out only once every reading is in', async () => {
    let times = 0
    const h = createTradeoffLoop(
      [
        [80, 60],
        [82, 50],
        [90, 40],
        [95, 30]
      ],
      {
        config: advise,
        measure: (command) => {
          if (command === 'cat time.txt' && ++times === 5) {
            h.service.pause(LOOP, 'after-iteration')
          }
        }
      }
    )
    await h.run()
    expect(h.row()).toMatchObject({ state: 'paused', iterationsCompleted: 2 })
    expect(judged(h)).toEqual([null])
    await h.run()
    expect(judged(h)).toEqual(['gain', 'gain'])
    expect(h.row().iterationsCompleted).toBe(3)
  })
})
