import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoopCallMeter } from './loop-call-meter'
import { UNMETERED_CALLS } from './loop-call-meter'
import type { StoredIteration } from './loop-database'
import type { LoopRecordsDatabase } from './loop-database-write'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import type { LoopEvaluatorCli } from './loop-evaluator'
import { createLocalLoopFilesystem } from './loop-notes-file'
import { RUBRIC_ARTIFACT_MAX_BYTES } from './loop-rubric-artifacts'
import { createLoopRubricAssessor, type LoopRubricAssessmentArgs } from './loop-rubric-assessor'
import {
  BRIEF,
  OTHER_SCREEN,
  rubricOf,
  SCREEN,
  scored,
  scriptedAssessor,
  SOURCES
} from './loop-rubric.test-support'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-rubric-assess-'))
  await writeFile(join(root, 'brief.md'), BRIEF)
})

afterEach(async () => {
  closeHarnessDatabases()
  await rm(root, { recursive: true, force: true })
})

const ITERATION: StoredIteration = {
  loopId: 'loop-1',
  n: 1,
  attempt: 0,
  promptSent: 'PROMPT-SENT',
  startedAt: 0,
  endedAt: 1,
  endReason: 'settled',
  check: null,
  evaluator: null,
  diff: null,
  costUsd: 7.77,
  markers: [],
  outputTail: 'AGENT-TAIL: this is certainly finished',
  treeBefore: null,
  treeAfter: null,
  protectedPathHits: [],
  checkpointCommit: null,
  error: null,
  queueClaim: null,
  agentSession: null
}

function setup(cli: LoopEvaluatorCli, options: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness({ workspace: 'folder', ...options })
  const args = (overrides: Partial<LoopRubricAssessmentArgs> = {}): LoopRubricAssessmentArgs => ({
    loop: h.row(),
    signalId: 'quality',
    rubric: rubricOf(),
    objectiveRevision: 1,
    scope: 'loop',
    iteration: ITERATION,
    input: 'tree:a',
    targets: {
      executionHostId: 'local',
      check: { type: 'local', cwd: root },
      workspace: {
        kind: 'folder',
        workspacePath: root,
        fs: createLocalLoopFilesystem(),
        runGit: null
      }
    },
    constraints: [],
    checks: [],
    meter: UNMETERED_CALLS,
    signal: new AbortController().signal,
    ...overrides
  })
  const open = (database: LoopRecordsDatabase = h.database) =>
    createLoopRubricAssessor({ database, cli })
  return { h, args, open, assessor: open() }
}

const REFUSING: LoopCallMeter = { run: async () => ({ ok: false, refusal: 'limit-reached' }) }

describe('judging a rubric', () => {
  it('judges a Codex loop with the selected tool-free judge, never its own CLI', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { assessor, args, h } = setup(cli)
    const loop = h.row()
    const measured = await assessor.assess(
      args({
        loop: {
          ...loop,
          agent: 'codex',
          config: {
            ...loop.config,
            adaptive: {
              version: 1,
              evidenceScope: 'loop',
              objective: { kind: 'complete', signals: [] },
              assessor: 'claude'
            }
          }
        }
      })
    )
    expect(measured).toMatchObject({ value: { kind: 'pass' } })
    const request = vi.mocked(cli.run).mock.calls[0]![0]
    expect(request.binary).toBe('claude')
    expect(request.args[request.args.indexOf('--tools') + 1]).toBe('')
    expect(request.args).toContain('--strict-mcp-config')
    expect(request.args).not.toContain('-m')
  })

  it('makes no call for a Codex loop whose separate judge was never selected', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { assessor, args, h } = setup(cli)
    const loop = h.row()
    const measured = await assessor.assess(
      args({
        loop: {
          ...loop,
          agent: 'codex',
          config: {
            ...loop.config,
            adaptive: {
              version: 1,
              evidenceScope: 'loop',
              objective: { kind: 'complete', signals: [] }
            }
          }
        }
      })
    )
    expect(measured).toMatchObject({
      value: { kind: 'unknown', reason: 'rubric-unsupported:assessor-agent' }
    })
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('passes supported work and files who judged it, why and at what cost', async () => {
    const { assessor, args } = setup(scriptedAssessor([{ sources: scored(1) }]))
    const measured = await assessor.assess(args())

    expect(measured).toMatchObject({ value: { kind: 'pass' }, feedback: null })
    expect(assessor.judgments('loop-1').get('1.0')).toMatchObject([
      {
        id: measured.judgmentId,
        signalId: 'quality',
        rubricId: 'brief',
        outcome: 'pass',
        criteria: [
          {
            id: 'sources',
            name: SOURCES.name,
            status: 'pass',
            score: 1,
            rationale: 'SECRET-RATIONALE',
            evidence: ['brief']
          }
        ],
        artifacts: [{ id: 'brief', unavailable: null }],
        assessor: { binary: 'claude', model: 'judge-1' },
        calls: { count: 1, costUsd: 0.01, unmeasured: 0 }
      }
    ])
  })

  it('tells the worker what is missing, without a word from the assessor', async () => {
    const { assessor, args } = setup(scriptedAssessor([{ sources: scored(0) }]))
    const measured = await assessor.assess(args())

    expect(measured.value).toEqual({ kind: 'fail', detail: 'mandatory_failed:sources' })
    expect(measured.feedback).toContain(`Not met: ${SOURCES.name}`)
    expect(JSON.stringify(measured)).not.toContain('SECRET-RATIONALE')
    expect(JSON.stringify(measured)).not.toContain(BRIEF)
  })

  it('shows people a rationale without the credentials it repeats', async () => {
    const leaky = { ...scored(0), rationale: 'It prints GITHUB_TOKEN=abcdef123456 in the text' }
    const { assessor, args } = setup(scriptedAssessor([{ sources: leaky }]))
    await assessor.assess(args())

    const [judgment] = assessor.judgments('loop-1').get('1.0') ?? []
    expect(judgment?.criteria[0]?.rationale).toContain('It prints')
    expect(judgment?.criteria[0]?.rationale).not.toContain('abcdef123456')
  })

  it('stores only bounded, redacted answers, and derives the same judgment from them', async () => {
    const secret = `npm_${'a1'.repeat(18)}`
    const { h, args, assessor, open } = setup(
      scriptedAssessor([
        {
          sources: {
            ...scored(1),
            thinking: 'PRIVATE-REASONING',
            rationale: `It cites ${secret}. ${'x'.repeat(5_000)}`
          },
          'made-up': { score: 1, note: 'PRIVATE-REASONING' }
        }
      ])
    )
    const measured = await assessor.assess(args())
    const [row] = h.database.connection().prepare('SELECT * FROM loop_rubric_calls').all()
    const stored = JSON.stringify(row)

    expect(stored).not.toContain(secret)
    expect(stored).not.toContain('PRIVATE-REASONING')
    expect(stored.length).toBeLessThan(2_000)
    expect(measured.value).toEqual({ kind: 'pass' })
    expect(await open().assess(args())).toEqual(measured)
  })

  it('stores no quote the assessor made up', async () => {
    const { h, args, assessor } = setup(
      scriptedAssessor([{ sources: scored(1, 'INVENTED quotation of a private file') }])
    )
    expect((await assessor.assess(args())).value).toEqual({
      kind: 'unknown',
      reason: 'quote_not_found'
    })
    const rows = h.database.connection().prepare('SELECT * FROM loop_rubric_calls').all()
    expect(JSON.stringify(rows)).not.toContain('INVENTED')
  })

  it('gives the assessor the task and the artifacts, and nothing about the worker', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { assessor, args } = setup(cli, {
      config: { promptSource: { kind: 'repeat', body: 'Write a sourced brief' } }
    })
    await assessor.assess(args())

    const [prompt = ''] = cli.prompts
    expect(prompt).toContain('Write a sourced brief')
    expect(prompt).toContain(BRIEF)
    for (const hidden of ['AGENT-TAIL', 'PROMPT-SENT', '7.77', 'claude', 'Fix tests', root]) {
      expect(prompt).not.toContain(hidden)
    }
  })

  it('judges a queue item against that item only', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { h, assessor, args } = setup(cli, {
      config: { promptSource: { kind: 'queue', repeatQueue: false } },
      queue: ['Write the brief', 'Write the summary']
    })
    const item = h.store.listQueue('loop-1')[1]
    await assessor.assess(args({ scope: `item:${item?.id}#${item?.claim}` }))

    expect(cli.prompts[0]).toContain('Write the summary')
    expect(cli.prompts[0]).not.toContain('Write the brief')
  })

  it.each([
    [
      'a claim whose quote is not in the work',
      [{ sources: scored(1, 'The auditors confirmed every figure.') }],
      'quote_not_found'
    ],
    ['an assessor that is not sure', [{ sources: scored(null) }], 'assessor_unsure'],
    ['an answer without the criterion', [{ other: scored(1) }], 'not_judged'],
    ['an outage', [null], 'assessor_failed']
  ])('never passes %s', async (_name, replies, reason) => {
    const { assessor, args } = setup(scriptedAssessor(replies))
    expect((await assessor.assess(args())).value).toEqual({ kind: 'unknown', reason })
  })
})

describe('what a rubric cannot override', () => {
  it.each([
    ['failed', { kind: 'fail', detail: 'constraint_failed:tests' }],
    ['unknown', { kind: 'unknown', reason: 'constraint_unknown:tests' }]
  ] as const)('spares the model call when a constraint is %s', async (status, value) => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { assessor, args } = setup(cli)
    const constraints = [{ id: 'tests', status, reason: null }]

    expect(await assessor.assess(args({ constraints }))).toMatchObject({ value, feedback: null })
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('fails work it passed before once a constraint fails on it', async () => {
    const { assessor, args } = setup(scriptedAssessor([{ sources: scored(1) }]))
    expect((await assessor.assess(args())).value.kind).toBe('pass')

    const constraints = [{ id: 'tests', status: 'failed' as const, reason: null }]
    expect((await assessor.assess(args({ constraints }))).value.kind).toBe('fail')
  })
})

describe('missing evidence', () => {
  it('asks the worker for a file that is not there, without paying for a judgment', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { assessor, args } = setup(cli)
    await rm(join(root, 'brief.md'))
    const measured = await assessor.assess(args())

    expect(measured.value).toEqual({ kind: 'unknown', reason: 'evidence_missing:text:not_found' })
    expect(measured.feedback).toContain('Missing evidence: text file brief.md')
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('names a file it cannot show whole as the reason, not as work to do', async () => {
    const { assessor, args } = setup(scriptedAssessor([]))
    await writeFile(join(root, 'brief.md'), 'a'.repeat(RUBRIC_ARTIFACT_MAX_BYTES + 1))
    const measured = await assessor.assess(args())

    expect(measured.value).toEqual({
      kind: 'unknown',
      reason: 'person_needed:evidence_missing:text:too_large'
    })
    expect(measured.feedback).toBeNull()
    expect(assessor.judgments('loop-1').get('1.0')?.[0]?.artifacts).toMatchObject([
      { unavailable: 'too_large' }
    ])
  })

  it('still judges when enough scored criteria have their evidence', async () => {
    const optional = { ...SOURCES, role: 'scored' as const }
    const rubric = rubricOf([], {
      rubric: {
        version: 1,
        id: 'brief',
        revision: 1,
        criteria: [optional, { ...optional, id: 'build', evidence: ['test-report'] }],
        minimumScored: 1
      },
      artifacts: [
        { id: 'brief', kind: 'text', path: 'brief.md' },
        { id: 'checks', kind: 'test-report' }
      ]
    })
    const { assessor, args } = setup(scriptedAssessor([{ sources: scored(1) }]))
    expect((await assessor.assess(args({ rubric }))).value.kind).toBe('pass')
  })
})

describe('a screenshot', () => {
  const rubric = rubricOf([{ ...SOURCES, evidence: ['screenshot'] }], {
    artifacts: [{ id: 'screen', kind: 'screenshot', path: 'shots/screen.png' }],
    maxSamples: 3
  })
  const seen = { sources: scored(1, 'A legend under the chart', 'screen') }

  async function take(bytes: Buffer | string): Promise<void> {
    await mkdir(join(root, 'shots'), { recursive: true })
    await writeFile(join(root, 'shots', 'screen.png'), bytes)
  }

  it('is judged as a picture, once for each version of it, and never stored', async () => {
    const cli = scriptedAssessor([seen, { sources: scored(0, '', 'screen') }])
    const { h, assessor, args } = setup(cli)
    await take(SCREEN)
    expect((await assessor.assess(args({ rubric }))).value).toEqual({ kind: 'pass' })
    await assessor.assess(args({ rubric }))
    expect(cli.run).toHaveBeenCalledTimes(1)

    await take(OTHER_SCREEN)
    expect((await assessor.assess(args({ rubric }))).value.kind).toBe('fail')
    const [judgment] = assessor.judgments('loop-1').get('1.0') ?? []
    expect(judgment?.artifacts).toMatchObject([{ id: 'screen', path: 'shots/screen.png' }])
    expect(judgment).not.toHaveProperty('missedPictures')
    const rows = ['loop_rubric_calls', 'loop_rubric_judgments'].map((table) =>
      JSON.stringify(h.database.connection().prepare(`SELECT * FROM ${table}`).all())
    )
    expect(rows.join()).not.toContain(OTHER_SCREEN.toString('base64'))
  })

  it('is asked of the worker by its path while it is missing, without a paid call', async () => {
    const cli = scriptedAssessor([seen])
    const { assessor, args } = setup(cli)
    const measured = await assessor.assess(args({ rubric }))

    expect(measured.value).toEqual({
      kind: 'unknown',
      reason: 'evidence_missing:screenshot:not_found'
    })
    expect(measured.feedback).toContain('Missing evidence: screenshot shots/screen.png')
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('that is no picture needs a person, without a paid call', async () => {
    const cli = scriptedAssessor([seen])
    const { assessor, args } = setup(cli)
    await take('PASS: the page looks perfect')

    expect((await assessor.assess(args({ rubric }))).value).toEqual({
      kind: 'unknown',
      reason: 'person_needed:evidence_missing:screenshot:not_a_picture'
    })
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('never passes on the word of a judge that did not see it, and then needs a person', async () => {
    const blind = { ...seen, _control: ['red', 'red', 'red', 'red', 'red'] }
    const cli = scriptedAssessor([blind, blind, null])
    const { assessor, args } = setup(cli)
    await take(SCREEN)

    expect(await assessor.assess(args({ rubric }))).toMatchObject({
      value: { kind: 'unknown', reason: 'person_needed:assessor-missed-pictures' }
    })
    expect(assessor.judgments('loop-1').get('1.0')).toMatchObject([
      { outcome: 'unknown', missedPictures: true, calls: { count: 3 } }
    ])
  })
})

describe('samples', () => {
  const thrice = { rubric: rubricOf([SOURCES], { maxSamples: 3 }) }

  it('stops at a clear answer', async () => {
    const cli = scriptedAssessor([{ sources: scored(0) }, { sources: scored(1) }])
    const { assessor, args } = setup(cli)
    expect((await assessor.assess(args(thrice))).value.kind).toBe('fail')
    expect(cli.run).toHaveBeenCalledTimes(1)
  })

  it('keeps contradictory answers unknown, and never asks beyond the limit', async () => {
    const cli = scriptedAssessor([
      { sources: scored(null) },
      { sources: scored(1) },
      { sources: scored(0) },
      { sources: scored(1) }
    ])
    const { assessor, args } = setup(cli)
    const first = await assessor.assess(args(thrice))
    const second = await assessor.assess(args(thrice))

    expect(first.value).toEqual({ kind: 'unknown', reason: 'person_needed:assessors_disagree' })
    expect(second).toEqual(first)
    expect(cli.run).toHaveBeenCalledTimes(3)
    expect(assessor.judgments('loop-1').get('1.0')).toHaveLength(1)
  })

  it('judges unchanged work once, and changed work again', async () => {
    const cli = scriptedAssessor([{ sources: scored(0) }, { sources: scored(1) }])
    const { assessor, args } = setup(cli)
    const next = { ...ITERATION, n: 2 }
    await assessor.assess(args())
    const unchanged = await assessor.assess(args({ iteration: next }))
    const changed = await assessor.assess(args({ iteration: next, input: 'tree:b' }))

    expect([unchanged.value.kind, changed.value.kind]).toEqual(['fail', 'pass'])
    expect(cli.run).toHaveBeenCalledTimes(2)
  })

  it('counts a call the app lost as a used sample of unknown cost', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }, { sources: scored(1) }])
    const { h, args, open } = setup(cli)
    let writes = 0
    const crashing = open({
      connection: () => h.database.connection(),
      isReadOnly: () => {
        writes += 1
        if (writes > 1) {
          throw new Error('disk full')
        }
        return false
      }
    })
    expect((await crashing.assess(args())).value.kind).toBe('unknown')

    const reopened = open()
    expect((await reopened.assess(args())).value).toEqual({
      kind: 'unknown',
      reason: 'assessor_failed'
    })
    expect(cli.run).toHaveBeenCalledTimes(1)
    expect(reopened.judgments('loop-1').get('1.0')?.[0]?.calls).toEqual({
      count: 1,
      costUsd: null,
      unmeasured: 1
    })
  })

  it('does not launch a call it could not record', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { h, args, open } = setup(cli)
    const report = vi.fn()
    const readOnly = open({
      connection: () => h.database.connection(),
      isReadOnly: () => true
    })
    const meter: LoopCallMeter = {
      run: async (_call, execute) => ({
        ok: true,
        value: await execute({ maxCostUsd: 1, report })
      })
    }
    expect((await readOnly.assess(args({ meter }))).value.kind).toBe('unknown')
    expect(cli.run).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledWith({ costUsd: 0, quality: 'reported' })
  })

  it('keeps earlier judgments readable through an outage and judges again afterwards', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }, null, { sources: scored(1) }])
    const { assessor, args } = setup(cli)
    const during = args({ iteration: { ...ITERATION, n: 2 }, input: 'tree:b' })
    const after = args({ iteration: { ...ITERATION, n: 3 }, input: 'tree:b' })

    await assessor.assess(args())
    expect((await assessor.assess(during)).value.kind).toBe('unknown')
    expect(assessor.judgments('loop-1').get('1.0')?.[0]?.outcome).toBe('pass')
    expect((await assessor.assess(after)).value.kind).toBe('pass')
  })
})

describe('limits', () => {
  it('reads a budget refusal as unknown and calls nothing', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { assessor, args } = setup(cli)

    expect(await assessor.assess(args({ meter: REFUSING }))).toEqual({
      value: { kind: 'unknown', reason: 'budget-refused: limit-reached' },
      feedback: null,
      judgmentId: null
    })
    expect(cli.run).not.toHaveBeenCalled()
  })

  it.each<[string, Parameters<typeof createHarness>[0], Partial<LoopRubricAssessmentArgs>, string]>(
    [
      [
        'a cost cap it would escape',
        { config: { caps: { maxCostUsd: 5 } } },
        {},
        'rubric-unsupported:cost-cap-unmetered'
      ],
      ['a workspace it cannot identify', {}, { input: null }, 'workspace-unreadable']
    ]
  )('judges nothing with %s', async (_name, options, overrides, reason) => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { h, assessor, args } = setup(cli, options)
    const rubric = rubricOf()
    const { config } = h.row()
    const loop = {
      ...h.row(),
      config: {
        ...config,
        done: {},
        adaptive: {
          version: 1 as const,
          evidenceScope: 'loop' as const,
          objective: {
            kind: 'complete' as const,
            signals: [
              {
                id: 'quality',
                required: true,
                runWhen: 'every-iteration' as const,
                probe: { kind: 'rubric' as const, rubric }
              }
            ]
          }
        }
      }
    }
    expect((await assessor.assess(args({ loop, ...overrides }))).value).toEqual({
      kind: 'unknown',
      reason
    })
    expect(cli.run).not.toHaveBeenCalled()
  })
})
