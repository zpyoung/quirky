import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  improveObjective,
  makeAdaptiveLoop
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type {
  LoopCheckpointList,
  LoopComparedResult,
  LoopRestorePreview,
  LoopRestoreRecord
} from '../../shared/fork-loops/loop-checkpoint'
import {
  comparedResult,
  comparisonOf,
  checkpointView,
  tradeoffObjective
} from '../../shared/fork-loops/loop-result-comparison.test-fixture'
import type { HandlerContext } from '../dispatch'
import { HANDLER_GROUPS } from '../handler-group-manifest'
import { COMMAND_SPECS } from '../specs'
import { LOOP_CHECKPOINT_HANDLERS } from './checkpoint-handlers'
import { LOOP_CHECKPOINT_COMMAND_SPECS } from './checkpoint-specs'
import { formatLoopDetail } from './format'

const callMock = vi.fn()

const preview: LoopRestorePreview = {
  reference: {
    version: 1,
    loopId: 'loop-1',
    checkpoint: 3,
    objectiveRevision: 1,
    scope: 'loop',
    attempt: { n: 1, attempt: 0 },
    input: 'tree:abc',
    outputs: null,
    epoch: 0
  },
  token: 'token-1',
  files: [
    { path: 'app.ts', change: 'replace', owner: 'loop', state: 'ready', reason: null },
    {
      path: 'user.ts',
      change: 'replace',
      owner: 'mixed',
      state: 'needs-consent',
      reason: 'it was also changed outside the loop'
    }
  ],
  diff: '-worse\n+better\n',
  diffTruncated: false,
  effects: [
    { seq: 1, at: 0, iteration: null, kind: 'reported', description: 'deployed the preview' }
  ],
  recovery: { state: 'full', reasons: [] }
}

const restored: LoopRestoreRecord = {
  seq: 1,
  checkpoint: 3,
  trigger: 'user',
  state: 'applied',
  at: 0,
  files: ['app.ts'],
  reason: null,
  differs: [],
  diff: null
}

function answer(...results: unknown[]): void {
  for (const result of results) {
    callMock.mockResolvedValueOnce({ id: 'rpc-1', ok: true, result })
  }
}

function context(flags: [string, string | boolean][]): HandlerContext {
  return {
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd: '/repo',
    json: false
  }
}

const target: [string, string][] = [
  ['loop-id', 'loop-1'],
  ['checkpoint', '3']
]
const restore = LOOP_CHECKPOINT_HANDLERS['loop restore']
const capable = { capabilities: [LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY] }
let printed: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  callMock.mockReset()
  process.exitCode = undefined
  printed = vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('quirky loop restore', () => {
  it('is reachable, and refuses a host that keeps no checkpoints', async () => {
    const names = LOOP_CHECKPOINT_COMMAND_SPECS.map(({ path }) => path.join(' '))
    expect(Object.keys(LOOP_CHECKPOINT_HANDLERS)).toEqual(names)
    expect(HANDLER_GROUPS.find(({ keys }) => keys.includes('loop restore'))?.keys).toEqual(names)
    expect(COMMAND_SPECS).toEqual(expect.arrayContaining(LOOP_CHECKPOINT_COMMAND_SPECS))

    answer({ capabilities: ['loops.v1'] })
    await expect(restore?.(context(target))).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(callMock).toHaveBeenCalledTimes(1)
  })

  it('only previews unless told to apply', async () => {
    answer(capable, preview)
    await restore?.(context(target))
    expect(callMock.mock.calls.slice(1)).toEqual([
      ['loops:previewRestore', { loopId: 'loop-1', checkpoint: 3 }]
    ])
    const output = String(printed.mock.calls[0]?.[0])
    expect(output).toContain('needs-consent  replace  user.ts  (mixed)')
    expect(output).toContain('reported: deployed the preview')
    expect(output).toContain('Token: token-1')
  })

  it('applies every file the loop owns, and none that it shares', async () => {
    answer(capable, preview, restored)
    await restore?.(context([...target, ['apply', 'token-1'], ['owned', true]]))
    expect(callMock.mock.lastCall).toEqual([
      'loops:applyRestore',
      { loopId: 'loop-1', checkpoint: 3, token: 'token-1', paths: ['app.ts'] }
    ])
    expect(process.exitCode).toBeUndefined()
  })

  it('fails the command when the host refused the restore', async () => {
    answer(capable, { ...restored, state: 'conflict', files: [], reason: 'app.ts: changed' })
    await restore?.(context([...target, ['apply', 'token-1'], ['path', 'app.ts']]))
    expect(printed).toHaveBeenCalledWith('Restored nothing: app.ts: changed.')
    expect(process.exitCode).toBe(1)
  })

  it.each<{ flags: [string, string | boolean][] }>([
    { flags: [['path', 'app.ts']] },
    { flags: [['apply', 'token-1']] },
    {
      flags: [
        ['apply', 'token-1'],
        ['export', true]
      ]
    }
  ])('rejects $flags before calling the host', async ({ flags }) => {
    await expect(restore?.(context([...target, ...flags]))).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(callMock).not.toHaveBeenCalled()
  })
})

describe('quirky loop checkpoints and choose', () => {
  const comparing = { capabilities: [...capable.capabilities, LOOPS_TRADEOFFS_RUNTIME_CAPABILITY] }
  const loop = makeAdaptiveLoop(tradeoffObjective, null)
  const listed = (
    results: LoopComparedResult[],
    comparison: Parameters<typeof comparisonOf>[1]
  ): LoopCheckpointList => ({
    checkpoints: results.map(({ checkpoint }) => checkpointView(checkpoint)),
    restores: [],
    effects: [],
    comparison: comparisonOf(results, comparison)
  })
  const show = LOOP_CHECKPOINT_HANDLERS['loop checkpoints']
  const choose = LOOP_CHECKPOINT_HANDLERS['loop choose']
  const output = (): string => String(printed.mock.lastCall?.[0])

  it('says what each result measured, why one is out, and how to answer the question', async () => {
    const results = [
      comparedResult(1, [90, 30]),
      comparedResult(2, [80, null]),
      comparedResult(3, [75, 40], {
        standing: 'dominated',
        dominatedBy: [{ checkpoint: 1, better: ['metric', 'time'] }],
        reasons: [{ code: 'dominated_by', subject: 'checkpoint:1' }]
      })
    ]
    answer(
      capable,
      listed(results, {
        selection: { kind: 'ask', reason: 'choice_not_authorized', options: [1, 2] }
      }),
      loop
    )
    await show?.(context([['loop-id', 'loop-1']]))
    const lines = output().split('\n')
    expect(lines).toContain('Compared on Quality (higher is better), Duration (lower is better)')
    expect(lines).toContain(
      '1  kept  Quality 90 points, 2 of 2 readings  Duration 30 s, 2 of 2 readings  at least $0.40 so far'
    )
    expect(output()).toContain('Duration not measured: no number was printed')
    expect(output()).toContain(
      'checkpoint 1 is at least as good on everything and better on Quality, Duration'
    )
    expect(output()).toContain('quirky loop choose loop-1 <checkpoint>')
    expect(output()).not.toContain('NaN')
  })

  it('calls a result kept only when it can be chosen', async () => {
    const unfinished = comparedResult(2, [80, 20], {
      standing: 'inconclusive',
      selectable: false,
      reasons: [{ code: 'constraint_unknown', subject: 'host:attempt' }]
    })
    answer(
      capable,
      listed([comparedResult(1, [90, null]), unfinished], {
        selection: { kind: 'ask', reason: 'choice_not_authorized', options: [1] }
      }),
      loop
    )
    await show?.(context([['loop-id', 'loop-1']]))
    expect(output()).toMatch(/^1  kept, partly unknown  /m)
    expect(output()).toMatch(/^2  excluded  .*its last attempt didn't finish$/m)
  })

  it('sends a choice and says what it did not do', async () => {
    answer(
      comparing,
      listed([comparedResult(5, [80, 15], { replaces: [2] })], {
        selection: { kind: 'selected', checkpoint: 5, reason: 'user_choice' },
        choice: { checkpoint: 5, at: 1 }
      })
    )
    await choose?.(
      context([
        ['loop-id', 'loop-1'],
        ['checkpoint', '2']
      ])
    )
    expect(callMock.mock.lastCall).toEqual([
      'loops:chooseCheckpoint',
      { loopId: 'loop-1', checkpoint: 2 }
    ])
    expect(output()).toContain("Checkpoint 2's files were measured again as checkpoint 5.")
    expect(output()).toContain('Nothing was restored.')

    answer(comparing, listed([], {}))
    await choose?.(
      context([
        ['loop-id', 'loop-1'],
        ['clear', true]
      ])
    )
    expect(callMock.mock.lastCall?.[1]).toEqual({ loopId: 'loop-1', checkpoint: null })
  })

  it('needs one answer, and a host that can take it', async () => {
    await expect(choose?.(context([['loop-id', 'loop-1']]))).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(choose?.(context([...target, ['clear', true]]))).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(callMock).not.toHaveBeenCalled()
    answer(capable)
    await expect(choose?.(context(target))).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(callMock).toHaveBeenCalledTimes(1)
  })

  it('names the open question where the loop is shown', () => {
    const asking = makeAdaptiveLoop(improveObjective, null, {
      state: 'completed',
      resultQuestion: { reason: 'choice_not_authorized', options: 3 }
    })
    const shown = formatLoopDetail(asking)
    expect(shown).toContain('3 results each do better on something.')
    expect(shown).toContain('Next: Choose the result you prefer.')
    expect(shown).toContain('quirky loop checkpoints loop-1')
  })
})
