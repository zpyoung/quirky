import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  improveObjective,
  maintainObjective,
  makeAdaptiveLoop
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type {
  AdaptiveLoopConfig,
  ImproveObjective,
  LoopObjective
} from '../../shared/fork-loops/adaptive-objective'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { HandlerContext } from '../dispatch'
import { REPEATED_FLAG_SEPARATOR } from '../args'
import { readAdaptiveOptions } from './adaptive-options'
import { LOOP_HANDLERS } from './handlers'

type FlagEntries = [string, string | boolean][]

const COMPARISON: ImproveObjective['comparison'] = {
  rubric: {
    version: 1,
    id: 'brief',
    revision: 1,
    criteria: [
      {
        id: 'clear',
        name: 'Clear',
        role: 'mandatory',
        anchors: [
          { score: 0, observable: 'Unclear' },
          { score: 1, observable: 'Clear' }
        ],
        passAt: 1,
        evidence: ['text']
      }
    ],
    minimumScored: 0
  },
  artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
  maxSamples: 1,
  pairwise: true
}

const ADAPTIVE_HOST = [
  LOOPS_RUNTIME_CAPABILITY,
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_DECISIONS_RUNTIME_CAPABILITY
]
const goal = (
  objective: LoopObjective,
  overrides: Partial<AdaptiveLoopConfig> = {}
): AdaptiveLoopConfig => ({ version: 1, evidenceScope: 'loop', objective, ...overrides })

let cwd: string
const callMock = vi.fn()

function read(flags: FlagEntries, adaptive?: AdaptiveLoopConfig, isQueue = false) {
  return readAdaptiveOptions(new Map(flags), {
    cwd,
    isQueue,
    ...(adaptive ? { current: { adaptive, done: {} } } : {})
  })
}

/** Runs a command against a host that advertises `capabilities` and holds `loop`. */
async function run(
  command: string,
  flags: FlagEntries,
  capabilities: string[],
  loop: LoopSnapshot
): Promise<[string, unknown][]> {
  callMock.mockImplementation(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result: method === 'status.get' ? { capabilities } : loop
  }))
  await LOOP_HANDLERS[command]({
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd,
    json: false
  })
  return mutations()
}

function mutations(): [string, unknown][] {
  return callMock.mock.calls
    .filter(([method]) => method === LOOPS_CHANNELS.create || method === LOOPS_CHANNELS.edit)
    .map(([method, params]) => [method, params])
}

function standardLoop(): LoopSnapshot {
  const loop = makeAdaptiveLoop(completeObjective, null, { revisions: { action: 7, config: 3 } })
  delete loop.config.adaptive
  loop.config.done = {
    check: { command: 'pnpm test', timeoutSeconds: 90, runWhen: 'on-claim' }
  }
  return loop
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'quirky-loop-goal-'))
  callMock.mockReset()
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('readAdaptiveOptions', () => {
  it.each<[string, AdaptiveLoopConfig]>([
    ['complete', goal(completeObjective)],
    [
      'improve',
      goal(improveObjective, {
        constraints: [
          {
            id: 'constraint-1',
            probe: { kind: 'command', command: 'pnpm lint', timeoutSeconds: 9 }
          }
        ]
      })
    ],
    ['maintain', goal(maintainObjective)]
  ])('reads back a %s goal exactly as `loop show --json` prints it', async (_kind, adaptive) => {
    writeFileSync(join(cwd, 'goal.json'), JSON.stringify(adaptive, null, 2))
    await expect(read([['objective-file', 'goal.json']])).resolves.toEqual(adaptive)
  })

  it('builds each goal from flags', async () => {
    await expect(
      read(
        [
          ['objective', 'complete'],
          ['check', 'pnpm test'],
          ['evaluator', 'no test was skipped'],
          ['constraint', ['pnpm lint', 'pnpm build'].join(REPEATED_FLAG_SEPARATOR)]
        ],
        undefined,
        true
      )
    ).resolves.toMatchObject({
      evidenceScope: 'queue-item',
      objective: {
        signals: [
          { id: 'check-1', required: true, runWhen: 'every-iteration' },
          { id: 'condition-1', required: true }
        ]
      },
      constraints: [{ probe: { command: 'pnpm lint' } }, { probe: { command: 'pnpm build' } }]
    })
    await expect(
      read([
        ['objective', 'improve'],
        ['metric', 'node bench.mjs'],
        ['unit', 'ms'],
        ['better', 'lower'],
        ['min-change', '5']
      ])
    ).resolves.toMatchObject({ objective: { direction: 'decrease', minimumChange: 5 } })
    await expect(
      read([
        ['objective', 'maintain'],
        ['metric', 'node latency.mjs'],
        ['unit', 'ms'],
        ['healthy-max', '200']
      ])
    ).resolves.toMatchObject({ objective: { healthy: { max: 200 }, sampleEveryMinutes: 60 } })
  })

  it('changes only the named part of a stored goal', async () => {
    const stored = goal({
      ...improveObjective,
      metric: { ...improveObjective.metric, label: 'Parse time', confirmReadings: 3 },
      comparison: COMPARISON
    })
    await expect(read([['min-change', '8']], stored)).resolves.toEqual(
      goal({
        ...improveObjective,
        minimumChange: 8,
        metric: { ...improveObjective.metric, label: 'Parse time', confirmReadings: 3 },
        comparison: COMPARISON
      })
    )
    const cleared = await read([['no-target', true]], stored)
    expect(cleared?.objective).not.toHaveProperty('target')
    const checked = await read([['check', 'pnpm test all']], goal(completeObjective))
    expect(checked?.objective).toMatchObject({
      signals: [
        {
          id: 'check-1',
          label: 'Parser tests',
          probe: { command: 'pnpm test all', timeoutSeconds: 60 }
        }
      ]
    })
  })

  it('compares the versions of an improve goal by a rubric, until it is removed', async () => {
    writeFileSync(join(cwd, 'rubric.json'), JSON.stringify({ ...COMPARISON, pairwise: false }))
    const compared = goal({ ...improveObjective, comparison: COMPARISON })
    await expect(read([['rubric-file', 'rubric.json']], goal(improveObjective))).resolves.toEqual(
      compared
    )
    await expect(read([['no-rubric', true]], compared)).resolves.toEqual(goal(improveObjective))
    await expect(read([['rubric-file', 'rubric.json']], goal(maintainObjective))).rejects.toThrow(
      '--rubric-file needs --objective complete or improve'
    )
  })

  it('selects the separate rubric judge explicitly, and refuses other values', async () => {
    const selected = await read([['rubric-assessor', 'claude']], goal(completeObjective))
    if (!selected) {
      throw new Error('expected the selected goal')
    }
    expect(selected.assessor).toBe('claude')
    const kept = await read([['check', 'pnpm test']], selected)
    expect(kept?.assessor).toBe('claude')
    await expect(read([['rubric-assessor', 'gemini']], goal(completeObjective))).rejects.toThrow(
      '--rubric-assessor needs claude or codex'
    )
  })

  it('leaves a command without goal flags to the ordinary settings', async () => {
    await expect(read([['check', 'pnpm test']])).resolves.toBeUndefined()
    await expect(read([['name', 'x']], goal(completeObjective))).resolves.toBeUndefined()
  })

  it.each<[string, FlagEntries, RegExp]>([
    ['a goal flag without a goal', [['metric', 'x']], /--metric needs --objective/],
    [
      "another goal's flag",
      [
        ['objective', 'complete'],
        ['check', 'x'],
        ['target', '1']
      ],
      /--target needs --objective improve/
    ],
    ['a complete goal nothing proves', [['objective', 'complete']], /needs --check/],
    [
      'a file and a flag',
      [
        ['objective-file', 'goal.json'],
        ['target', '1']
      ],
      /can't be used with --target/
    ],
    [
      '--standard and a goal',
      [
        ['standard', true],
        ['objective', 'complete']
      ],
      /--standard cannot be combined/
    ]
  ])('refuses %s', async (_name, flags, message) => {
    await expect(read(flags)).rejects.toThrow(message)
  })

  it('refuses to edit a goal written by a newer Quirky', async () => {
    const newer = JSON.parse(JSON.stringify({ ...goal(improveObjective), version: 2 }))
    await expect(read([['target', '1']], newer)).rejects.toThrow(/Update Quirky/)
  })
})

describe('goals on the wire', () => {
  const createFlags: FlagEntries = [
    ['worktree', 'id:repo-1::/repo'],
    ['agent', 'claude'],
    ['prompt', 'go'],
    ['objective', 'complete'],
    ['check', 'pnpm test'],
    ['max-iterations', '5']
  ]

  it('sends the check as a signal and never as a done check as well', async () => {
    callMock.mockReset()
    const loop = { ...standardLoop(), worktree: { id: 'repo-1::/repo' } }
    const [[method, params]] = await run('loop create', createFlags, ADAPTIVE_HOST, loop)
    expect(method).toBe(LOOPS_CHANNELS.create)
    expect(params).toMatchObject({
      config: {
        done: {},
        caps: { maxIterations: 5 },
        adaptive: { objective: { signals: [{ probe: { command: 'pnpm test' } }] } }
      }
    })
  })

  it('sends an older host nothing and names the flag to leave out', async () => {
    const host = [LOOPS_RUNTIME_CAPABILITY]
    await expect(run('loop create', createFlags, host, standardLoop())).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('--objective')
    })
    const budget: FlagEntries = [...createFlags, ['max-resets', '1']]
    await expect(
      run('loop create', budget, [...host, LOOPS_ADAPTIVE_RUNTIME_CAPABILITY], standardLoop())
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('budget')
    })
    expect(mutations()).toEqual([])
  })

  it('turns the done check of a Standard loop into its goal, against the version it read', async () => {
    const sent = await run(
      'loop edit',
      [
        ['loop-id', 'loop-1'],
        ['objective', 'complete']
      ],
      ADAPTIVE_HOST,
      standardLoop()
    )
    expect(sent).toEqual([
      [
        LOOPS_CHANNELS.edit,
        {
          loopId: 'loop-1',
          expectedRevision: 3,
          patch: {
            done: {},
            adaptive: goal({
              kind: 'complete',
              signals: [
                {
                  id: 'check-1',
                  required: true,
                  runWhen: 'on-claim',
                  probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 90 }
                }
              ]
            })
          }
        }
      ]
    ])
  })

  it('returns a loop to Standard without touching its limits', async () => {
    const loop = makeAdaptiveLoop(
      improveObjective,
      null,
      {},
      { config: { budget: { maxResets: 1 } } }
    )
    const sent = await run(
      'loop edit',
      [
        ['loop-id', 'loop-1'],
        ['standard', true]
      ],
      ADAPTIVE_HOST,
      loop
    )
    expect(sent).toEqual([
      [LOOPS_CHANNELS.edit, { loopId: 'loop-1', patch: { adaptive: null, budget: null } }]
    ])
  })
})
