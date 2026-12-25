import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  improveObjective,
  makeAdaptiveLoop
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopTradeoffs, TradeoffMetric } from '../../shared/fork-loops/adaptive-objective'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import { TRADEOFF_CHECKPOINT_POLICY } from '../../shared/fork-loops/loop-tradeoff-setup'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { REPEATED_FLAG_SEPARATOR } from '../args'
import type { HandlerContext } from '../dispatch'
import { LOOP_HANDLERS } from './handlers'

type FlagEntries = [string, string | boolean][]

const HOST: string[] = [
  LOOPS_RUNTIME_CAPABILITY,
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
]
const size: TradeoffMetric = {
  id: 'size',
  label: 'Size',
  command: 'node size.mjs',
  timeoutSeconds: 60,
  unit: 'KB',
  direction: 'decrease',
  minimumChange: 1
}
const tradeoffs: LoopTradeoffs = { metrics: [size], order: ['size', 'metric'] }
const IMPROVE: FlagEntries = [
  ['objective', 'improve'],
  ['metric', 'node bench.mjs'],
  ['unit', 'ms'],
  ['better', 'lower'],
  ['min-change', '5']
]
const FROM_FILE: [string, string] = ['tradeoffs-file', 'tradeoffs.json']

const callMock = vi.fn()
let cwd = ''

/** Runs a command against `loop` on a host with `capabilities`, and returns what it was sent. */
async function run(
  command: string,
  flags: FlagEntries,
  loop: LoopSnapshot = makeAdaptiveLoop(improveObjective, null),
  capabilities = HOST
): Promise<Record<string, unknown> | undefined> {
  callMock.mockReset()
  callMock.mockImplementation(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result: method.startsWith('loops:') ? loop : { capabilities, worktree: { id: 'folder:f1' } }
  }))
  await LOOP_HANDLERS[command]?.({
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd,
    json: false
  })
  return sent()
}

function sent(): Record<string, unknown> | undefined {
  return callMock.mock.calls.find(
    ([method]) => method === LOOPS_CHANNELS.create || method === LOOPS_CHANNELS.edit
  )?.[1]
}

const create = (flags: FlagEntries, capabilities?: string[]) =>
  run(
    'loop create',
    [['agent', 'claude'], ['worktree', 'folder:f1'], ...IMPROVE, ...flags],
    undefined,
    capabilities
  )
const edit = (flags: FlagEntries, loop?: LoopSnapshot) =>
  run('loop edit', [['loop-id', 'loop-1'], ...flags], loop)

const trading = (checkpoints = TRADEOFF_CHECKPOINT_POLICY): LoopSnapshot =>
  makeAdaptiveLoop({ ...improveObjective, tradeoffs }, null, {}, { config: { checkpoints } })

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'quirky-loop-tradeoffs-'))
  writeFileSync(join(cwd, 'tradeoffs.json'), JSON.stringify(tradeoffs))
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('trade-offs from the command line', () => {
  it('starts a loop that measures them and keeps the results they compare', async () => {
    const files = ['score.txt', 'out/time.txt']
    expect(
      await create([
        ['prompt', 'go'],
        FROM_FILE,
        ['keep-output', files.join(REPEATED_FLAG_SEPARATOR)]
      ])
    ).toMatchObject({
      config: {
        adaptive: { objective: { tradeoffs } },
        checkpoints: { ...TRADEOFF_CHECKPOINT_POLICY, outputs: files }
      }
    })
  })

  it('compares the whole loop, not one item, when a queue starts with them', async () => {
    const queue: FlagEntries = [
      ['preset', 'queue'],
      ['queue-item', 'one'],
      ['target', '100']
    ]
    expect(await create([...queue, FROM_FILE])).toMatchObject({
      config: { adaptive: { evidenceScope: 'loop' } }
    })
  })

  it('compares the whole loop when they are added to a goal about each item', async () => {
    const perItem = makeAdaptiveLoop(improveObjective, null, undefined, {
      goal: { evidenceScope: 'queue-item' }
    })
    expect(await edit([FROM_FILE], perItem)).toMatchObject({
      patch: { adaptive: { evidenceScope: 'loop', objective: { ...improveObjective, tradeoffs } } }
    })
  })

  it('keeps them and the stored policy when another setting changes', async () => {
    const params = await edit([['target', '80']], trading())
    expect(params).toMatchObject({
      patch: { adaptive: { objective: { target: 80, tradeoffs } } }
    })
    expect(params?.patch).not.toHaveProperty('checkpoints')
  })

  it('adds the policy a loop lacks, and changes only the files of one it has', async () => {
    expect(await edit([FROM_FILE])).toMatchObject({
      patch: { checkpoints: TRADEOFF_CHECKPOINT_POLICY }
    })
    const stored = { ...TRADEOFF_CHECKPOINT_POLICY, explorationIterations: 7 }
    expect((await edit([['keep-output', 'score.txt']], trading(stored)))?.patch).toEqual({
      checkpoints: { ...stored, outputs: ['score.txt'] }
    })
  })

  it('removes them and nothing else', async () => {
    const params = await edit([['no-tradeoffs', true]], trading())
    expect(params?.patch).toEqual({
      adaptive: { version: 1, evidenceScope: 'loop', objective: improveObjective }
    })
  })

  it('gives a new constraint an id no trade-off has', async () => {
    const loop = makeAdaptiveLoop(
      { ...improveObjective, tradeoffs: { metrics: [{ ...size, id: 'constraint-1' }] } },
      null
    )
    expect(await edit([['constraint', 'pnpm lint']], loop)).toMatchObject({
      patch: { adaptive: { constraints: [{ id: 'constraint-2' }] } }
    })
  })

  it('sends nothing to a host that can not compare', async () => {
    const older = HOST.filter((capability) => capability !== LOOPS_TRADEOFFS_RUNTIME_CAPABILITY)
    await expect(create([['prompt', 'go'], FROM_FILE], older)).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining("can't compare results on several numbers")
    })
    expect(sent()).toBeUndefined()
  })

  it.each<[string, FlagEntries, string]>([
    [
      'files to keep for a loop that keeps no results',
      [['keep-output', 'a.txt']],
      '--tradeoffs-file'
    ],
    [
      'a file outside the workspace',
      [FROM_FILE, ['keep-output', '../a.txt']],
      'path inside the workspace'
    ],
    [
      'a goal of another kind',
      [['objective', 'complete'], ['check', 'pnpm test'], FROM_FILE],
      '--objective improve'
    ]
  ])('refuses %s', async (_name, flags, message) => {
    await expect(edit(flags)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(message)
    })
    expect(sent()).toBeUndefined()
  })
})
