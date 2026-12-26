import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  raceOf
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type {
  LoopObservation,
  ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import { LOOPS_RACES_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import type {
  LoopRaceView,
  RaceMeasurement,
  RaceState,
  RaceWorkerView
} from '../../shared/fork-loops/loop-race'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { REPEATED_FLAG_SEPARATOR, normalizeCommandPositionals, parseArgs } from '../args'
import type { HandlerContext } from '../dispatch'
import { HANDLER_GROUPS } from '../handler-group-manifest'
import { COMMAND_SPECS } from '../specs'
import { LOOP_RACE_COMMAND_SPECS } from './agent-race-specs'
import { formatLoopDetail, formatLoopList } from './format'
import { LOOP_RACE_HANDLERS } from './race-commands'
import { formatLoopRaces } from './race-format'

type FlagEntries = [string, string | boolean][]

const adaptive = makeAdaptiveLoop(improveObjective, null).config.adaptive

function observed(value: ObservationValue, signalId = 'metric'): LoopObservation {
  return {
    seq: 1,
    round: 1,
    at: 1,
    iteration: null,
    scope: 'loop',
    objectiveRevision: 1,
    signalId,
    source: { kind: 'command', subject: 'node bench.mjs' },
    input: null,
    value,
    reliability: 'deterministic',
    evidence: [],
    outputTail: null
  }
}
const measuredAs = (...values: ObservationValue[]): RaceMeasurement => ({
  observations: values.map((value) => observed(value)),
  doubts: [],
  elapsedMs: 1
})
const ms = (value: number): ObservationValue => ({ kind: 'reading', value, unit: 'ms' })

function worker(lane: number, overrides: Partial<RaceWorkerView> = {}): RaceWorkerView {
  return {
    lane,
    wave: 1,
    opId: `race:${lane}`,
    state: 'checked',
    reason: null,
    asked: { agent: 'claude', model: null, effort: null, hint: null },
    ran: null,
    parent: 3,
    candidate: 3 + lane,
    duplicateOf: null,
    measured: measuredAs(ms(100)),
    standing: 'frontier',
    startedAt: 1,
    endedAt: 2,
    activeMs: 120_000,
    cost: { usd: 0.4, heldUsd: null, quality: 'reported' },
    ...overrides
  }
}

function raceView(overrides: Partial<LoopRaceView> = {}): LoopRaceView {
  return {
    id: 'race-1',
    loopId: 'loop-1',
    revision: 9,
    state: 'needs-choice',
    reason: 'The results need a person to choose between them.',
    purpose: 'apply',
    trigger: 'person',
    compareWith: null,
    config: raceOf(2),
    start: { checkpoint: 3, measured: measuredAs(ms(120)) },
    workers: [worker(1), worker(2)],
    selected: null,
    selectionReason: null,
    alternatives: [4, 5],
    saved: [4, 5],
    gain: null,
    modes: null,
    createdAt: 1,
    deadlineAt: null,
    endedAt: null,
    retained: [],
    ...overrides
  }
}

const callMock = vi.fn()
let printed: ReturnType<typeof vi.spyOn>
let answers: Record<string, unknown> = {}

async function run(command: string, flags: FlagEntries, json = false): Promise<string> {
  await LOOP_RACE_HANDLERS[command]?.({
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd: '/repo',
    json
  })
  return String(printed.mock.lastCall?.[0])
}
const sent = (method: string): unknown =>
  callMock.mock.calls.find(([called]) => called === method)?.[1]

const LOOP: [string, string] = ['loop-id', 'loop-1']
const TARGET: FlagEntries = [LOOP, ['race-id', 'race-1']]
const APPLY: FlagEntries = [...TARGET, ['apply', '5'], ['token', 'token-1']]

beforeEach(() => {
  process.exitCode = undefined
  printed = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  answers = {
    'status.get': { capabilities: [LOOPS_RACES_RUNTIME_CAPABILITY] },
    'loops:get': makeAdaptiveLoop(improveObjective, null, { revisions: { action: 4, config: 2 } }),
    'loops:races': [raceView()],
    'loops:startRace': raceView({ state: 'requested', reason: null, alternatives: [] }),
    'loops:answerRace': raceView({ state: 'applied', reason: null })
  }
  callMock.mockReset()
  callMock.mockImplementation(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result: answers[method]
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('quirky loop race', () => {
  it('offers the commands, and sends nothing to a host that can not race', async () => {
    const names = LOOP_RACE_COMMAND_SPECS.map(({ path }) => path.join(' '))
    expect(Object.keys(LOOP_RACE_HANDLERS)).toEqual(names)
    expect(HANDLER_GROUPS.find(({ keys }) => keys.includes('loop race'))?.keys).toEqual(names)
    expect(COMMAND_SPECS).toEqual(expect.arrayContaining(LOOP_RACE_COMMAND_SPECS))

    answers['status.get'] = { capabilities: ['loops.v1'] }
    for (const [command, flags] of [
      ['loop race', [LOOP]],
      ['loop races', [LOOP]],
      ['loop race-answer', [...TARGET, ['keep', true]]]
    ] satisfies [string, FlagEntries][]) {
      await expect(run(command, flags)).rejects.toMatchObject({ code: 'incompatible_runtime' })
    }
    expect(callMock.mock.calls.filter(([method]) => /race/i.test(method))).toEqual([])
  })

  it('asks for one against the version of the loop it just read, and says what it holds', async () => {
    const output = await run('loop race', [LOOP])
    expect(sent('loops:startRace')).toEqual({
      loopId: 'loop-1',
      purpose: 'apply',
      expectedRevision: { action: 4, config: 2 }
    })
    expect(output).toContain('Race race-1: waiting for the loop to reach its next step.')
    expect(output).toContain('Holds 12m and $1.00, checks included, for each of 2 workers')
  })

  it('repeats an earlier race without applying anything', async () => {
    await expect(run('loop race', [LOOP, ['compare', 'race-1']])).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(callMock).not.toHaveBeenCalled()
    await run('loop race', [LOOP, ['compare', 'race-1'], ['waves', '2']])
    expect(sent('loops:startRace')).toMatchObject({
      purpose: 'compare',
      compareWith: 'race-1',
      waves: 2
    })
  })
})

describe('quirky loop race-answer', () => {
  it('reads both ids and the switches from a real command line', () => {
    const line = 'loop race-answer loop-1 race-1 --apply 5 --token t --owned --json'.split(' ')
    const paths = COMMAND_SPECS.map(({ path }) => path)
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(line, paths, COMMAND_SPECS))
    expect(Object.fromEntries(parsed.flags)).toEqual({
      'loop-id': 'loop-1',
      'race-id': 'race-1',
      apply: '5',
      token: 't',
      owned: true,
      json: true
    })
  })

  it.each<[string, string]>([
    ['keep', 'keep-current'],
    ['stop', 'cancel'],
    ['check-saved', 'check-saved']
  ])('sends --%s for the race as it is now', async (flag, kind) => {
    await run('loop race-answer', [...TARGET, [flag, true]])
    expect(sent('loops:answerRace')).toEqual({
      loopId: 'loop-1',
      raceId: 'race-1',
      revision: 9,
      answer: { kind }
    })
  })

  it('applies the named files, or with --owned those only the loop changed', async () => {
    const named = ['src/a.ts', 'src/b.ts']
    await run('loop race-answer', [...APPLY, ['path', named.join(REPEATED_FLAG_SEPARATOR)]])
    expect(sent('loops:answerRace')).toMatchObject({
      answer: { kind: 'apply', checkpoint: 5, token: 'token-1', paths: named }
    })
    expect(sent('loops:previewRestore')).toBeUndefined()

    callMock.mockClear()
    answers['loops:previewRestore'] = {
      files: [
        { path: 'src/a.ts', state: 'ready' },
        { path: 'mine.ts', state: 'needs-consent' }
      ]
    }
    await run('loop race-answer', [...APPLY, ['owned', true]])
    expect(sent('loops:answerRace')).toMatchObject({ answer: { paths: ['src/a.ts'] } })
    expect(process.exitCode).toBeUndefined()
  })

  it('fails the command when the host applied nothing', async () => {
    answers['loops:answerRace'] = raceView({
      state: 'conflict',
      reason: 'Nothing was applied: src/a.ts changed'
    })
    const output = await run('loop race-answer', [...APPLY, ['path', 'src/a.ts']])
    expect(output).toContain('Nothing was applied: src/a.ts changed')
    expect(process.exitCode).toBe(1)
  })

  it.each<{ flags: FlagEntries }>([
    { flags: TARGET },
    { flags: [...TARGET, ['keep', true], ['stop', true]] },
    { flags: [...APPLY, ['keep', true]] },
    { flags: [...TARGET, ['keep', true], ['owned', true]] },
    { flags: [...TARGET, ['apply', '5'], ['owned', true]] },
    { flags: APPLY }
  ])('refuses $flags before asking the host', async ({ flags }) => {
    await expect(run('loop race-answer', flags)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(callMock).not.toHaveBeenCalled()
  })

  it('answers no race the loop does not have', async () => {
    answers['loops:races'] = [raceView({ id: 'race-2' })]
    await expect(run('loop race-answer', [...TARGET, ['keep', true]])).rejects.toThrow(
      /no recent race race-1/
    )
    expect(sent('loops:answerRace')).toBeUndefined()
  })
})

describe('quirky loop races', () => {
  it('shows what each worker did and never a missing number as zero', () => {
    const output = formatLoopRaces(
      [
        raceView({
          workers: [
            worker(1, {
              measured: measuredAs(ms(110), ms(112)),
              cost: { usd: 0.4, heldUsd: null, quality: 'partial' }
            }),
            worker(2, {
              state: 'unverified',
              reason: 'setup failed',
              candidate: 5,
              measured: null,
              standing: null,
              activeMs: null,
              cost: { usd: 0, heldUsd: 1, quality: 'unavailable' }
            }),
            worker(3, { state: 'duplicate', duplicateOf: 1, candidate: null })
          ],
          gain: {
            overStart: [{ id: 'metric', from: 120, to: null, relation: 'unknown' }],
            overFirst: null,
            spentUsd: null,
            elapsedMs: 60_000,
            distinct: 1,
            passing: 1
          }
        })
      ],
      adaptive
    )
    const lines = output.split('\n')
    expect(lines).toContain('  Start: checkpoint 3  node bench.mjs 120 ms')
    expect(lines).toContain(
      '  Worker 1, wave 1: claude (default model)  checked  among the best  2m  at least $0.40'
    )
    expect(lines).toContain(
      '    Result: checkpoint 4, from checkpoint 3  node bench.mjs 110 ms, 112 ms'
    )
    expect(lines).toContain(
      "  Worker 2, wave 1: claude (default model)  couldn't be checked  time unknown  cost not measured, $1.00 held"
    )
    expect(lines).toContain('    Result: checkpoint 5, from checkpoint 3  not measured')
    expect(output).toContain('same files as worker 1')
    expect(output).toContain("node bench.mjs 120 to not measured (can't be compared)")
    expect(output).toContain('Cost not measured')
  })

  it('shows a check of the goal as pass or fail', () => {
    const passes = (value: ObservationValue): RaceMeasurement => ({
      observations: [observed(value, 'check-1')],
      doubts: [],
      elapsedMs: 1
    })
    const output = formatLoopRaces(
      [
        raceView({
          start: { checkpoint: 3, measured: passes({ kind: 'fail' }) },
          workers: [worker(1, { measured: passes({ kind: 'pass' }) })],
          gain: {
            overStart: [{ id: 'check-1', from: 0, to: 1, relation: 'better' }],
            overFirst: null,
            spentUsd: 0.4,
            elapsedMs: 60_000,
            distinct: 1,
            passing: 1
          }
        })
      ],
      undefined
    )
    expect(output).toContain(
      'Best result compared with the start: node bench.mjs Fail to Pass (better)'
    )
  })

  it('offers only the answers the race takes', () => {
    const waiting = formatLoopRaces([raceView()], adaptive)
    expect(waiting).toContain('Results to apply: checkpoint 4, checkpoint 5')
    expect(waiting).toContain('quirky loop race-answer loop-1 race-1 --keep')
    expect(waiting).not.toMatch(/--check-saved|--stop/)

    const running = formatLoopRaces([raceView({ state: 'running', alternatives: [] })], adaptive)
    expect(running).not.toMatch(/--apply|--keep/)
    expect(running).toContain('--stop')

    const interrupted = raceView({
      state: 'interrupted',
      alternatives: [],
      workers: [worker(1, { state: 'submitted' })]
    })
    expect(formatLoopRaces([interrupted], adaptive)).toContain('--check-saved')
    const nothingSaved = { ...interrupted, workers: [worker(1, { state: 'failed' })] }
    expect(formatLoopRaces([nothingSaved], adaptive)).not.toContain('--check-saved')

    const ended = formatLoopRaces([raceView({ state: 'kept', alternatives: [] })], adaptive)
    expect(ended).not.toContain('race-answer')
    expect(ended).toContain('Saved results: checkpoint 4, checkpoint 5')
    expect(ended).toContain('quirky loop restore loop-1 <checkpoint> --export')
  })

  it('never shows a credential that a failed launch printed', () => {
    const secret = 'API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
    const output = formatLoopRaces(
      [
        raceView({
          state: 'failed',
          reason: `no worker started: ${secret}`,
          workers: [worker(1, { state: 'failed', reason: `launch failed: ${secret}` })]
        })
      ],
      adaptive
    )
    expect(output).toContain('no worker started')
    expect(output).toContain('launch failed')
    expect(output).not.toContain('abcdefghijklmnopqrstuvwxyz')
  })

  it('claims no winner between two ways of working without enough evidence', () => {
    const output = formatLoopRaces(
      [
        raceView({
          state: 'compared',
          purpose: 'compare',
          compareWith: 'race-0',
          modes: { verdict: 'inconclusive', doubts: ['cost-unknown'] }
        })
      ],
      adaptive
    )
    expect(output).toContain("There isn't enough evidence to tell")
    expect(output).toContain('not all of their cost was measured')
  })

  it('prints the races as the host sent them with --json, and says when there are none', async () => {
    const races = answers['loops:races']
    expect(JSON.parse(await run('loop races', [LOOP, ['limit', '5']], true))).toMatchObject({
      result: races
    })
    expect(sent('loops:races')).toEqual({ loopId: 'loop-1', limit: 5 })
    answers['loops:races'] = []
    expect(await run('loop races', [LOOP])).toBe('This loop has not raced.')
  })
})

describe('a race where its loop is listed and shown', () => {
  const racing = (race: NonNullable<LoopSnapshot['race']>): LoopSnapshot =>
    makeAdaptiveLoop(completeObjective, null, { race })
  const workers = { total: 3, working: 2 }

  it('says how many approaches race, or that a person has to choose', () => {
    const running = racing({ id: 'race-1', revision: 1, state: 'running', workers })
    expect(formatLoopList([running])).toMatch(/racing 3 approaches$/)
    expect(formatLoopDetail(running)).toContain(
      'Race: racing, 2 of 3 working. See it with: quirky loop races loop-1'
    )
    const waiting = racing({ id: 'race-1', revision: 2, state: 'needs-choice', workers })
    expect(formatLoopList([waiting])).toMatch(/race: needs your choice$/)
  })

  it('asks a person to answer the race before anything else a paused loop waits for', () => {
    const paused = (state: RaceState): string =>
      formatLoopDetail({
        ...racing({ id: 'race-1', revision: 2, state, workers }),
        state: 'paused',
        pauseReason: 'cap-iterations'
      })
    expect(paused('conflict')).toContain('Next: Answer the race, then resume.')
    expect(paused('kept')).not.toContain('Answer the race')
  })

  it('lists no race that is over, but says when a worker may still run', () => {
    const over = racing({
      id: 'race-1',
      revision: 3,
      state: 'cancelled',
      workers: { total: 3, working: 1 }
    })
    expect(formatLoopList([over])).not.toContain('rac')
    expect(formatLoopDetail(over)).toContain('1 worker may still be running')
  })
})
