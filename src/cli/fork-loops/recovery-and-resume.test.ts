import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  makeRecovery,
  pendingRestore
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import { ADAPTIVE_LOOP_CHANNELS } from '../../shared/fork-loops/adaptive-loop-api'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_ATTEMPTS_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_RECOVERY_RUNTIME_CAPABILITY,
  LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import { LOOP_UNAVAILABLE_ACTION_TEXT } from '../../shared/fork-loops/loop-action-availability'
import { LOOP_AGENT_CHANNELS } from '../../shared/fork-loops/loop-agent-api'
import type {
  LoopAgentsReport,
  LoopAgentsSummary,
  LoopAgentSessionView
} from '../../shared/fork-loops/loop-agent-report'
import { UNCONFIRMED_PROMPT_DETAIL } from '../../shared/fork-loops/loop-decision-rules'
import type { LoopCheckpointPolicy } from '../../shared/fork-loops/loop-checkpoint-policy'
import {
  LOOP_RECOVERY_UNSUPPORTED_TEXT,
  LOOP_WAIT_TEXT
} from '../../shared/fork-loops/loop-recovery-text'
import type { LoopConfig, LoopSnapshot, PauseReason } from '../../shared/fork-loops/loop-types'
import type { HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime/types'
import { LOOP_HANDLERS } from './handlers'
import { LOOP_COMMAND_SPECS } from './specs'

type FlagEntries = [string, string | boolean][]

const OLD_HOST = [LOOPS_RUNTIME_CAPABILITY, LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]
const HOST = [
  ...OLD_HOST,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_ATTEMPTS_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY
]
const GOAL: FlagEntries = [
  ['objective', 'improve'],
  ['metric', 'node bench.mjs'],
  ['unit', 'ms'],
  ['better', 'lower'],
  ['min-change', '5']
]
const POLICY: LoopCheckpointPolicy = {
  version: 1,
  explorationIterations: 2,
  recovery: 'ask',
  outputs: ['score.txt']
}

const callMock = vi.fn()
const log = vi.fn()

/** Runs a command on a host that answers each method with `answers`; returns what it was asked. */
async function run(
  command: string,
  flags: FlagEntries,
  {
    capabilities = HOST,
    answers = {}
  }: Partial<Record<'capabilities', string[]>> & {
    answers?: Record<string, unknown>
  } = {}
): Promise<[string, unknown][]> {
  callMock.mockReset()
  callMock.mockImplementation(async (method: string) => {
    const result = {
      [LOOPS_CHANNELS.get]: loop(),
      'status.get': { capabilities },
      ...answers
    }[method] ?? { ...loop(), worktree: { id: 'folder:f1' } }
    if (result instanceof Error) {
      throw result
    }
    return { id: 'rpc-1', ok: true, result }
  })
  await LOOP_HANDLERS[command]?.({
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd: '/',
    json: false
  })
  return asked()
}

const asked = (): [string, unknown][] =>
  callMock.mock.calls
    .filter(([method]) => method.startsWith('loops:'))
    .map(([method, params]) => [method, params])
const shown = (): string => log.mock.calls.flat().join('\n')

const loop = (config: Partial<LoopConfig> = {}, more: Partial<LoopSnapshot> = {}): LoopSnapshot =>
  makeAdaptiveLoop(
    improveObjective,
    null,
    { revisions: { config: 4, action: 9 }, ...more },
    { config }
  )

beforeEach(() => {
  log.mockReset()
  vi.spyOn(console, 'log').mockImplementation(log)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('quirky loop resume', () => {
  const RESUME: FlagEntries = [['loop-id', 'loop-1']]

  it('resumes only the loop it has just read', async () => {
    expect(await run('loop resume', [...RESUME, ['add-iterations', '2']])).toEqual([
      [LOOPS_CHANNELS.get, { loopId: 'loop-1' }],
      [LOOPS_CHANNELS.resume, { loopId: 'loop-1', addIterations: 2, expectedRevision: 9 }]
    ])
  })

  it('says to look again when the loop changed meanwhile', async () => {
    const answers = {
      [LOOPS_CHANNELS.resume]: new RuntimeClientError('loop_changed', 'The loop changed')
    }
    await expect(run('loop resume', RESUME, { answers })).rejects.toMatchObject({
      code: 'loop_changed',
      message: expect.stringContaining('quirky loop show loop-1')
    })
    expect(log).not.toHaveBeenCalled()
  })

  it('asks an older host what it always asked', async () => {
    expect(await run('loop resume', RESUME, { capabilities: OLD_HOST })).toEqual([
      [LOOPS_CHANNELS.resume, { loopId: 'loop-1' }]
    ])
  })

  it('sends nothing to a host without loops, and reads the loop before resuming on a newer one', async () => {
    const atCap = loop(
      { caps: { maxCostUsd: 3 } },
      { state: 'paused', pauseReason: 'cap-cost', costUsd: 3 }
    )
    const answers = { [LOOPS_CHANNELS.get]: atCap }
    await expect(run('loop resume', RESUME, { capabilities: [], answers })).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
    expect(asked()).toEqual([])

    expect(await run('loop resume', RESUME, { capabilities: OLD_HOST, answers })).toEqual([
      [LOOPS_CHANNELS.resume, { loopId: 'loop-1' }]
    ])
    expect(await run('loop resume', RESUME, { capabilities: HOST, answers })).toEqual([
      [LOOPS_CHANNELS.get, { loopId: 'loop-1' }],
      [LOOPS_CHANNELS.resume, { loopId: 'loop-1', expectedRevision: 9 }]
    ])
  })
})

describe('why a loop waits', () => {
  const LOOP: FlagEntries = [['loop-id', 'loop-1']]
  const NEW_HOST = [...HOST, LOOPS_RECOVERY_RUNTIME_CAPABILITY]
  const waiting = loop(
    {},
    {
      state: 'paused',
      pauseReason: 'interrupted-by-restart',
      recovery: makeRecovery('loop_turn_unconfirmed')
    }
  )
  const answers = { [LOOPS_CHANNELS.get]: waiting }

  it('says what is uncertain, with commands for the state it read', async () => {
    await run('loop show', LOOP, { capabilities: NEW_HOST, answers })
    expect(shown()).toContain(`Why it paused: ${LOOP_WAIT_TEXT.loop_turn_unconfirmed}`)
    expect(shown()).toContain('quirky loop resume loop-1 --revision 9')
    expect(shown()).toContain('quirky loop stop loop-1 --revision 9')
    expect(shown()).not.toContain(LOOP_RECOVERY_UNSUPPORTED_TEXT)
  })

  it('gives the warning about a lost connection once', async () => {
    const lost = loop(
      {},
      {
        state: 'paused',
        pauseReason: 'unverifiable',
        pauseDetail: UNCONFIRMED_PROMPT_DETAIL,
        recovery: makeRecovery('loop_turn_unconfirmed')
      }
    )
    const answered = { [LOOPS_CHANNELS.get]: lost }
    await run('loop show', LOOP, { capabilities: NEW_HOST, answers: answered })
    expect(shown()).toContain(`Why it paused: ${LOOP_WAIT_TEXT.loop_turn_unconfirmed}`)
    expect(shown()).not.toContain(UNCONFIRMED_PROMPT_DETAIL)

    log.mockReset()
    await run('loop show', LOOP, { capabilities: OLD_HOST, answers: answered })
    expect(shown()).toContain(`Detail: ${UNCONFIRMED_PROMPT_DETAIL}`)
  })

  it.each<[PauseReason, string]>([
    ['cap-iterations', 'quirky loop resume loop-1 --add-iterations <n> --revision 9'],
    ['cap-cost', 'quirky loop edit loop-1 --max-cost <usd>'],
    ['cap-time', 'quirky loop edit loop-1 --max-minutes <n>']
  ])('names the command that gets a loop past its %s', async (pauseReason, command) => {
    const recovery = makeRecovery('loop_agent_waiting')
    const capped = loop(
      {},
      {
        state: 'paused',
        pauseReason,
        recovery: {
          ...recovery,
          items: recovery.items.map((item) => ({
            ...item,
            cause: 'loop_paused',
            actions: [
              { action: 'retry', available: false, reason: 'raise-loop-limit' },
              { action: 'cancel', available: true, reason: 'use-loop-stop' }
            ]
          }))
        }
      }
    )
    await run('loop show', LOOP, {
      capabilities: NEW_HOST,
      answers: { [LOOPS_CHANNELS.get]: capped }
    })
    expect(shown()).toContain(command)
    expect(shown()).not.toContain('quirky loop resume loop-1 --revision')
  })

  it('names one pending decision and offers no resume before its answer', async () => {
    const asks = loop(
      {},
      {
        state: 'paused',
        pauseReason: 'no-progress',
        ownerDecisions: { pending: pendingRestore },
        recovery: makeRecovery('loop_decision_open')
      }
    )
    await run('loop show', LOOP, {
      capabilities: NEW_HOST,
      answers: { [LOOPS_CHANNELS.get]: asks }
    })
    expect(shown().split(`Decision needed: ${pendingRestore.title}`)).toHaveLength(2)
    expect(shown()).not.toContain('Why it paused')
    expect(shown()).not.toContain('quirky loop resume')
  })

  it.each([
    ['resume', LOOPS_CHANNELS.resume, { loopId: 'loop-1', expectedRevision: 7 }],
    [
      'stop',
      LOOPS_CHANNELS.stop,
      { loopId: 'loop-1', mode: 'after-iteration', expectedRevision: 7 }
    ]
  ])('sends %s once for the state the person read, and says when it is stale', async (...given) => {
    const [verb, channel, params] = given
    const stale = run(`loop ${verb}`, [...LOOP, ['revision', '7']], {
      capabilities: NEW_HOST,
      answers: { [channel]: new RuntimeClientError('loop_changed', 'The loop changed') }
    })
    await expect(stale).rejects.toMatchObject({
      code: 'loop_changed',
      message: expect.stringContaining('quirky loop show loop-1')
    })
    expect(asked()).toEqual([[channel, params]])
  })

  it('says in one sentence that an older host can not explain it, and asks it nothing it would refuse', async () => {
    await run('loop show', LOOP, { capabilities: OLD_HOST, answers })
    expect(shown().split(LOOP_RECOVERY_UNSUPPORTED_TEXT)).toHaveLength(2)
    expect(shown()).not.toContain('--revision')
    for (const verb of ['resume', 'stop']) {
      await expect(
        run(`loop ${verb}`, [...LOOP, ['revision', '9']], { capabilities: OLD_HOST, answers })
      ).rejects.toMatchObject({ message: LOOP_UNAVAILABLE_ACTION_TEXT['host-too-old'] })
      expect(asked()).toEqual([])
    }
    expect(await run('loop stop', LOOP, { capabilities: OLD_HOST })).toEqual([
      [LOOPS_CHANNELS.stop, { loopId: 'loop-1', mode: 'after-iteration' }]
    ])
  })
})

describe('going back to an earlier result', () => {
  const sent = (calls: [string, unknown][]) => calls.at(-1)?.[1]
  const edit = async (flags: FlagEntries, config: Partial<LoopConfig> = {}) =>
    sent(
      await run('loop edit', [['loop-id', 'loop-1'], ...flags], {
        answers: { [LOOPS_CHANNELS.get]: loop(config) }
      })
    )
  const create = async (flags: FlagEntries, capabilities?: string[]) =>
    sent(
      await run(
        'loop create',
        [['agent', 'claude'], ['worktree', 'folder:f1'], ['prompt', 'go'], ...GOAL, ...flags],
        { capabilities }
      )
    )

  it.each(['ask', 'automatic'] as const)(
    'sets it to %s and keeps the outputs',
    async (recovery) => {
      expect(await create([['recovery', recovery]])).toMatchObject({
        config: { checkpoints: { version: 1, recovery, explorationIterations: 3 } }
      })
      expect(
        await edit(
          [
            ['recovery', recovery],
            ['recovery-after', '0']
          ],
          { checkpoints: POLICY }
        )
      ).toMatchObject({ patch: { checkpoints: { ...POLICY, recovery, explorationIterations: 0 } } })
    }
  )

  it('turns it off, and changes nothing without the flags', async () => {
    expect(await edit([['recovery', 'off']], { checkpoints: POLICY })).toMatchObject({
      patch: { checkpoints: null }
    })
    expect(await create([['recovery', 'off']])).not.toHaveProperty('config.checkpoints')
    expect(await edit([['name', 'New']], { checkpoints: POLICY })).toMatchObject({
      patch: { name: 'New' }
    })
    expect(await edit([['name', 'New']])).not.toHaveProperty('patch.checkpoints')
  })

  it.each<[FlagEntries, string]>([
    [[['recovery', 'always']], '--recovery must be one of: off, ask, automatic'],
    [[['recovery-after', '2']], 'add --recovery'],
    [
      [
        ['recovery', 'off'],
        ['recovery-after', '2']
      ],
      'leave out --recovery-after'
    ],
    [
      [
        ['recovery', 'ask'],
        ['recovery-after', '101']
      ],
      '--recovery-after:'
    ]
  ])('refuses %j', async (flags, message) => {
    await expect(create(flags)).rejects.toThrow(message)
  })

  it('asks before a fresh session, and stops asking', async () => {
    expect(await create([['ask-before-reset', true]])).toMatchObject({
      config: { resetApproval: 'ask' }
    })
    expect(await edit([['no-ask-before-reset', true]], { resetApproval: 'ask' })).toMatchObject({
      patch: { resetApproval: null }
    })
    expect(await create([['ask-before-reset', 'false']])).not.toHaveProperty('config.resetApproval')
  })

  it.each<[string, string]>([
    ['recovery', 'ask'],
    ['ask-before-reset', 'true']
  ])('sends an older host no --%s', async (flag, value) => {
    await expect(create([[flag, value]], OLD_HOST)).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining(`--${flag}`)
    })
    expect(asked()).toEqual([])
  })

  it('takes every one of these flags', () => {
    const allowed = (name: string) =>
      LOOP_COMMAND_SPECS.find(({ path }) => path.join(' ') === `loop ${name}`)?.allowedFlags
    const flags = ['recovery', 'recovery-after', 'ask-before-reset']
    expect(allowed('create')).toEqual(expect.arrayContaining(flags))
    expect(allowed('edit')).toEqual(expect.arrayContaining([...flags, 'no-ask-before-reset']))
  })
})

describe('naming who made an attempt', () => {
  const session = (overrides: Partial<LoopAgentSessionView>): LoopAgentSessionView => ({
    seq: 1,
    member: 'main',
    agent: 'claude',
    model: null,
    effort: null,
    permission: null,
    state: 'released',
    detail: null,
    startedAt: 1,
    endedAt: 50,
    ...overrides
  })
  const summary: LoopAgentsSummary = {
    level: 'other-agents',
    builder: { member: 'fast', agent: 'codex', model: 'gpt-5', isMain: false, sinceIteration: 2 },
    changesUsed: 1,
    maxChanges: 4,
    changing: null,
    next: null,
    lastChange: null,
    openFindings: 0
  }
  const agents: Pick<LoopAgentsReport, 'sessions'> = {
    sessions: [
      session({}),
      session({ seq: 2, member: 'fast', agent: 'codex', model: 'gpt-5', startedAt: 60 })
    ]
  }
  const iteration = (n: number, endedAt: number) => ({
    n,
    attempt: 0,
    endReason: 'settled',
    startedAt: endedAt - 1,
    endedAt,
    check: null,
    adaptive: { observations: [], recommendation: null, decision: null }
  })
  const answers = {
    [LOOPS_CHANNELS.get]: makeAdaptiveLoop(completeObjective, null, { agents: summary }),
    [LOOP_AGENT_CHANNELS.agents]: agents,
    [LOOPS_CHANNELS.iterations]: [iteration(1, 40), iteration(2, 90)]
  }

  it('names the agent and the model it was asked for', async () => {
    await run('loop iterations', [['loop-id', 'loop-1']], { answers })
    expect(shown()).toMatch(/#1\.0[^#]*Agent: claude \(main\), default model/)
    expect(shown()).toMatch(/#2\.0[^#]*Agent: codex \(fast\), gpt-5 requested/)
  })

  it('names nobody where the host cannot say', async () => {
    const calls = await run('loop iterations', [['loop-id', 'loop-1']], {
      answers,
      capabilities: OLD_HOST
    })
    expect(calls.map(([method]) => method)).not.toContain(LOOP_AGENT_CHANNELS.agents)
    expect(shown()).not.toContain('Agent:')
  })

  it('does the same for the attempts', async () => {
    const attempt = {
      n: 2,
      attempt: 0,
      scope: { objectiveRevision: '1' },
      claimed: { approach: null, hypothesis: null },
      verified: { observations: [], measurement: null },
      time: { startedAt: 80, endedAt: 90, activeMs: 1000, activeMsUnknown: false },
      cost: { micros: null, quality: 'unavailable' },
      disposition: 'unchanged',
      actionTaken: null,
      evidence: []
    }
    await run('loop attempts', [['loop-id', 'loop-1']], {
      answers: {
        ...answers,
        [ADAPTIVE_LOOP_CHANNELS.attempts]: { attempts: [attempt], omitted: 0, findings: [] }
      }
    })
    expect(shown()).toContain('Agent: codex (fast), gpt-5 requested')
  })
})
