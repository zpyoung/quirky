import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  raceOf
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { HandlerContext } from '../dispatch'
import { LOOP_HANDLERS } from './handlers'

type FlagEntries = [string, string | boolean][]

const HOST: string[] = [
  LOOPS_RUNTIME_CAPABILITY,
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY
]
const rotating: LoopAgentPlan = {
  version: 1,
  exploration: 'other-agents',
  pool: [{ id: 'codex', agent: 'codex' }],
  maxChanges: 6
}
const race = raceOf(2)

const callMock = vi.fn()
let cwd = ''

/** Runs a command against `loop` on a host with `capabilities`, and returns what it was sent. */
async function run(
  command: string,
  flags: FlagEntries,
  loop: LoopSnapshot,
  capabilities: string[]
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

const plain = makeAdaptiveLoop(completeObjective, null)
const COMPLETE: FlagEntries = [
  ['objective', 'complete'],
  ['check', 'pnpm test']
]

const create = (flags: FlagEntries, capabilities = HOST) =>
  run(
    'loop create',
    [['agent', 'claude'], ['worktree', 'folder:f1'], ['prompt', 'go'], ...flags],
    plain,
    capabilities
  )
const edit = (flags: FlagEntries, loop = plain) =>
  run('loop edit', [['loop-id', 'loop-1'], ...flags], loop, HOST)

function file(name: string, content: unknown): string {
  writeFileSync(join(cwd, name), typeof content === 'string' ? content : JSON.stringify(content))
  return name
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'quirky-loop-agents-'))
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** The JSON samples of the guide, which agents copy as they are. */
function guideSample(key: string): string {
  const guide = readFileSync(join(__dirname, '../../../skill-guides/quirky-loop.md'), 'utf8')
  const samples = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map(([, json]) => json ?? '')
  const sample = samples.find((json) => key in JSON.parse(json))
  return sample ?? ''
}

describe('agents and races from the command line', () => {
  it('starts a loop with a level and nothing else', async () => {
    expect(
      await create([...COMPLETE, ['exploration', 'new-approach'], ['no-progress', true]])
    ).toMatchObject({
      config: { agents: { version: 1, exploration: 'new-approach', pool: [], maxChanges: 4 } }
    })
  })

  it('starts a loop from the sample files of the guide', async () => {
    const params = await create([
      ...COMPLETE,
      ['no-progress', true],
      ['agents-file', file('agents.json', guideSample('exploration'))],
      ['race', file('race.json', guideSample('approaches'))]
    ])
    expect(params).toMatchObject({
      config: {
        agents: { exploration: 'other-agents', critic: { agent: 'claude' } },
        race: { filesOnly: true, waves: 1 }
      }
    })
  })

  it('lets --exploration replace the level of the file', async () => {
    const plan = { ...rotating, exploration: 'keep-going', rotateEvery: 2 }
    const agentsFile: [string, string] = ['agents-file', file('agents.json', plan)]
    const fromFile = await create([...COMPLETE, agentsFile])
    expect(fromFile).toMatchObject({ config: { agents: plan } })
    const pool = file('pool.json', { ...rotating, exploration: 'keep-going' })
    expect(
      await create([
        ...COMPLETE,
        ['agents-file', pool],
        ['exploration', 'other-agents'],
        ['no-progress', true]
      ])
    ).toMatchObject({ config: { agents: rotating } })
  })

  it('stops the other agents with a lower level and keeps the rest of the plan', async () => {
    const loop = makeAdaptiveLoop(completeObjective, null, {}, { config: { agents: rotating } })
    expect((await edit([['exploration', 'new-approach']], loop))?.patch).toEqual({
      agents: { ...rotating, exploration: 'new-approach', pool: [] }
    })
  })

  it('removes the plan or the race and nothing else', async () => {
    const loop = makeAdaptiveLoop(
      completeObjective,
      null,
      {},
      { config: { agents: rotating, race } }
    )
    expect((await edit([['no-agents', true]], loop))?.patch).toEqual({ agents: null })
    expect((await edit([['no-race', true]], loop))?.patch).toEqual({ race: null })
  })

  it.each<[string, string, FlagEntries, string]>([
    [
      'a plan',
      LOOPS_AGENTS_RUNTIME_CAPABILITY,
      [['agents-file', 'agents.json']],
      'retry without --exploration and --agents-file'
    ],
    [
      'other agents',
      LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
      [['agents-file', 'agents.json']],
      "can't hand a loop to another agent"
    ],
    ['a race', LOOPS_RACES_RUNTIME_CAPABILITY, [['race', 'race.json']], 'retry without --race']
  ])('sends nothing to a host that can not take %s', async (_name, missing, flags, message) => {
    file('agents.json', rotating)
    file('race.json', race)
    const older = HOST.filter((capability) => capability !== missing)
    await expect(
      create([...COMPLETE, ['no-progress', true], ...flags], older)
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining(message)
    })
    expect(sent()).toBeUndefined()
  })

  it.each<[string, FlagEntries, unknown, string]>([
    ['a level that does not exist', [['exploration', 'race']], {}, 'must be one of'],
    [
      'both ways at once',
      [
        ['exploration', 'keep-going'],
        ['no-agents', true]
      ],
      {},
      'not both'
    ],
    ['other agents without any', [['exploration', 'other-agents']], {}, '"pool"'],
    [
      'an unknown agent',
      [['agents-file', 'input.json']],
      { ...rotating, pool: [{ id: 'x', agent: 'nobody' }] },
      'pool.0.agent: Unknown agent'
    ],
    [
      "the loop's own agent in the pool",
      [['agents-file', 'input.json']],
      { ...rotating, pool: [{ id: 'main', agent: 'codex' }] },
      'pool.0.id: "main" already names'
    ],
    [
      'a race whose waves do not split its workers',
      [['race', 'input.json']],
      { ...race, waves: 3 },
      'waves: Every wave needs the same number of workers'
    ],
    [
      'a race nobody vouched for',
      [['race', 'input.json']],
      { ...race, filesOnly: false },
      'filesOnly'
    ],
    [
      'a race with no time left for the checks',
      [['race', 'input.json']],
      { ...race, workerMinutes: 60 },
      'Give the whole race more'
    ],
    [
      'a race without a cost per worker under a cost cap',
      [
        ['race', 'input.json'],
        ['max-cost', '5']
      ],
      { ...race, workerCostUsd: null },
      'Set the cost per worker'
    ]
  ])('refuses %s', async (_name, flags, content, message) => {
    file('input.json', content)
    await expect(edit(flags)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(message)
    })
    expect(sent()).toBeUndefined()
  })

  it('names the flag a level or a race still needs', async () => {
    await expect(create([...COMPLETE, ['exploration', 'new-approach']])).rejects.toThrow(
      /add --no-progress/
    )
    await expect(create([['race', file('race.json', race)]])).rejects.toThrow(/add --objective/)
    await expect(
      create([
        ['exploration', 'new-approach'],
        ['no-progress', true]
      ])
    ).rejects.toThrow(/add --objective/)
    expect(sent()).toBeUndefined()
  })

  it('checks a new limit against the race it comes with, not the one the loop had', async () => {
    const capped = makeAdaptiveLoop(
      improveObjective,
      null,
      {},
      { config: { caps: { maxCostUsd: 5 } } }
    )
    const uncosted: [string, string] = ['race', file('race.json', { ...race, workerCostUsd: null })]
    await expect(edit([uncosted], capped)).rejects.toThrow(/cost cap/)
    expect(await edit([uncosted, ['no-max-cost', true]], capped)).toMatchObject({
      patch: { race: { workerCostUsd: null } }
    })
  })
})
