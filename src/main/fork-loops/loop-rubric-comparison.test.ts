import { execFile } from 'node:child_process'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoopObservation } from '../../shared/fork-loops/adaptive-observation'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { createAdaptiveIterationDetails, withoutAssessorWords } from './adaptive-iteration-details'
import { UNMETERED_CALLS, type LoopCallMeter } from './loop-call-meter'
import type { StoredIteration } from './loop-database'
import { diffSnapshots, snapshotWorkingTree } from './loop-diff'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { closeHarnessDatabases, createHarness, PASS } from './loop-driver.test-support'
import type { LoopEvaluatorCli, LoopEvaluatorRequest } from './loop-evaluator'
import { createLocalLoopFilesystem, type LoopGitRunner } from './loop-notes-file'
import { createLoopRubricAssessor } from './loop-rubric-assessor'
import type { LoopRubricComparisonArgs } from './loop-rubric-comparison'
import {
  OTHER_SCREEN,
  readAssessorInput,
  rubricOf,
  SCREEN,
  SOURCES,
  squaresShown
} from './loop-rubric.test-support'

const execFileAsync = promisify(execFile)
const RUBRIC: LoopRubric = rubricOf(undefined, { pairwise: true })
const PLAIN = 'The brief lists every figure with its source, plainly.'
const CLEAR = 'The brief lists every figure with its source, in a CLEAR table.'
const WEAK = 'The brief lists figures and names no source at all: UNSOURCED.'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-rubric-compare-'))
  await git(['init', '-q'])
})

afterEach(async () => {
  closeHarnessDatabases()
  await rm(root, { recursive: true, force: true })
})

const git: LoopGitRunner = (args, options) =>
  execFileAsync('git', args, {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', ...options?.env }
  })

function targets(): LoopTargets {
  return {
    executionHostId: 'local',
    check: { type: 'local', cwd: root },
    workspace: {
      kind: 'git',
      workspacePath: root,
      fs: createLocalLoopFilesystem(),
      runGit: git
    }
  }
}

async function version(text: string): Promise<string> {
  await writeFile(join(root, 'brief.md'), text)
  const tree = await snapshotWorkingTree(targets().workspace)
  return `tree:${tree?.treeId}`
}

type Judge = (versions: string[], request: LoopEvaluatorRequest) => string | null

/** Reads what a real assessor would be shown, and prefers `first`, `second` or `tie` as told. */
function assessorPreferring(prefer: Judge) {
  const asked: ('absolute' | 'pairwise')[] = []
  const run = vi.fn<LoopEvaluatorCli['run']>(async (request) => {
    const nonce = /RESULT-([0-9a-f]+):/.exec(request.input)?.[1]
    const versions = [PLAIN, CLEAR, WEAK]
      .filter((text) => request.input.includes(text))
      .sort((a, b) => request.input.indexOf(a) - request.input.indexOf(b))
    const isPair = request.input.includes('You are comparing two versions')
    asked.push(isPair ? 'pairwise' : 'absolute')
    const preferred = isPair ? prefer(versions, request) : null
    if (isPair && preferred === null) {
      return { ok: false, error: 'exited with code 1' }
    }
    const quote = versions[preferred === 'second' ? 1 : 0] ?? ''
    const evidence = [{ artifactId: 'brief', quote }]
    const answer = isPair
      ? { preferred, evidence, rationale: 'SECRET-RATIONALE' }
      : { score: quote === WEAK ? 0 : 1, evidence, rationale: 'SECRET-RATIONALE' }
    return {
      ok: true,
      stdout: `RESULT-${nonce}: ${JSON.stringify({ sources: answer })}`,
      usage: { costUsd: 0.01, quality: 'reported' }
    }
  })
  return { asked, run }
}

const clearest: Judge = (versions) => (versions.indexOf(CLEAR) === 0 ? 'first' : 'second')

const ITERATION: StoredIteration = {
  loopId: 'loop-1',
  n: 1,
  attempt: 0,
  promptSent: '',
  startedAt: 0,
  endedAt: 1,
  endReason: 'settled',
  check: null,
  evaluator: null,
  diff: null,
  costUsd: null,
  markers: [],
  outputTail: null,
  treeBefore: null,
  treeAfter: null,
  protectedPathHits: [],
  checkpointCommit: null,
  error: null,
  queueClaim: null,
  agentSession: null
}

const improving = (comparison: LoopRubric = RUBRIC): Partial<LoopConfig> => ({
  done: {},
  adaptive: {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'improve',
      metric: { command: 'bench', timeoutSeconds: 60, unit: 'ms', confirmReadings: 1 },
      direction: 'decrease',
      minimumChange: 5,
      comparison
    }
  }
})

/** Compares `newer` with `older`, which is also where the work started. */
async function compare(
  cli: LoopEvaluatorCli,
  [older, newer]: [string, string],
  overrides: Partial<LoopRubricComparisonArgs> = {}
) {
  const h = createHarness({ config: improving(overrides.rubric) })
  const incumbent = await version(older)
  const input = await version(newer)
  const args: LoopRubricComparisonArgs = {
    loop: h.row(),
    signalId: 'comparison',
    rubric: RUBRIC,
    objectiveRevision: 1,
    scope: 'loop',
    iteration: ITERATION,
    input,
    targets: targets(),
    compare: { incumbent: { iteration: null, input: incumbent }, baseline: incumbent },
    meter: UNMETERED_CALLS,
    signal: new AbortController().signal,
    ...overrides
  }
  const open = () => createLoopRubricAssessor({ database: h.database, cli })
  const assessor = open()
  return { args, open, assessor, measured: await assessor.compare(args) }
}

describe('comparing two versions', () => {
  it.each<[string, Judge, string, string]>([
    ['the newer one', clearest, 'candidate', 'candidate'],
    [
      'the earlier one',
      (versions) => (versions.indexOf(PLAIN) === 0 ? 'first' : 'second'),
      'incumbent',
      'incumbent'
    ],
    ['neither', () => 'tie', 'tie', 'tie'],
    ['whichever came first', () => 'first', 'inconclusive', 'disagreement']
  ])('keeps what both orders say when they prefer %s', async (_name, prefer, result, preferred) => {
    const cli = assessorPreferring(prefer)
    const { measured, assessor } = await compare(cli, [PLAIN, CLEAR])

    expect(measured).toMatchObject({ value: { kind: 'comparison', result }, feedback: null })
    expect(cli.asked).toEqual(['absolute', 'absolute', 'pairwise', 'pairwise'])
    const [judgment] = assessor.judgments('loop-1').get('1.0') ?? []
    expect(judgment).toMatchObject({
      outcome: 'pass',
      calls: { count: 4, unmeasured: 0 },
      comparison: {
        incumbent: null,
        incumbentOutcome: 'pass',
        result,
        criteria: [{ id: 'sources', preferred }]
      }
    })
  })

  it('shows both orders the same evidence and never says which version is new', async () => {
    const cli = assessorPreferring(clearest)
    await compare(cli, [PLAIN, CLEAR])
    const [forward = '', reversed = ''] = cli.run.mock.calls
      .map(([{ input }]) => input.replace(/[0-9a-f]{24}/g, 'NONCE'))
      .filter((input) => input.includes('comparing two versions'))

    expect(forward.indexOf(CLEAR)).toBeLessThan(forward.indexOf(PLAIN))
    expect(reversed).toBe(forward.replace(CLEAR, '\0').replace(PLAIN, CLEAR).replace('\0', PLAIN))
    expect(forward).not.toMatch(/candidate|incumbent|iteration|newer|baseline/i)
  })

  it.each<[string, [string, string], string]>([
    ['a newer version that fails the rubric', [CLEAR, WEAK], 'incumbent'],
    ['an earlier version that fails it', [WEAK, CLEAR], 'candidate']
  ])('lets no preference save %s', async (_name, versions, result) => {
    const cli = assessorPreferring(() => 'first')
    const { measured } = await compare(cli, versions)

    expect(measured.value).toEqual({ kind: 'comparison', result })
    expect(cli.asked).not.toContain('pairwise')
  })

  it('reads the kept files of a state whose id also names the loop outputs', async () => {
    const cli = assessorPreferring(clearest)
    const [older, newer] = [await version(PLAIN), await version(CLEAR)]
    const incumbent = `${older}+outputs:a`
    const { measured } = await compare(cli, [PLAIN, CLEAR], {
      input: `${newer}+outputs:b`,
      compare: { incumbent: { iteration: null, input: incumbent }, baseline: incumbent }
    })

    expect(measured.value).toEqual({ kind: 'comparison', result: 'candidate' })
  })

  it('asks nothing about evidence that did not change', async () => {
    const cli = assessorPreferring(clearest)
    const { measured } = await compare(cli, [PLAIN, PLAIN])

    expect(measured.value).toEqual({ kind: 'comparison', result: 'tie' })
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('is unknown while one order is missing, and then asks only for that one', async () => {
    let outages = 1
    const cli = assessorPreferring((versions, request) =>
      versions[0] === PLAIN && outages-- > 0 ? null : clearest(versions, request)
    )
    const { measured, args, open } = await compare(cli, [PLAIN, CLEAR])
    expect(measured.value).toEqual({ kind: 'unknown', reason: 'assessor-failed' })

    // a restart opens a new assessor on the same database
    expect((await open().compare(args)).value).toEqual({ kind: 'comparison', result: 'candidate' })
    expect(cli.run).toHaveBeenCalledTimes(5)
    await open().compare(args)
    expect(cli.run).toHaveBeenCalledTimes(5)
  })

  it('prefers nothing when the budget pays for only one order', async () => {
    let left = 3
    const meter: LoopCallMeter = {
      run: async (call, execute) =>
        left-- > 0 ? UNMETERED_CALLS.run(call, execute) : { ok: false, refusal: 'limit-reached' }
    }
    const cli = assessorPreferring(clearest)
    const { measured } = await compare(cli, [PLAIN, CLEAR], { meter })

    expect(measured.value).toEqual({ kind: 'unknown', reason: 'budget-refused: limit-reached' })
    expect(cli.run).toHaveBeenCalledTimes(3)
  })

  it('does not guess about a version Git no longer has', async () => {
    const cli = assessorPreferring(clearest)
    const gone = `tree:${'a'.repeat(40)}`
    const { measured } = await compare(cli, [PLAIN, CLEAR], {
      compare: { incumbent: { iteration: null, input: gone }, baseline: gone }
    })

    expect(measured.value).toEqual({ kind: 'unknown', reason: 'earlier-version-unavailable' })
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('reads no link a version kept', async () => {
    const cli = assessorPreferring(clearest)
    await symlink('/etc/hosts', join(root, 'linked.md'))
    const { assessor } = await compare(cli, [PLAIN, CLEAR], {
      rubric: { ...RUBRIC, artifacts: [{ id: 'brief', kind: 'text', path: 'linked.md' }] }
    })

    expect(cli.run).not.toHaveBeenCalled()
    expect(assessor.judgments('loop-1').get('1.0')).toMatchObject([
      { artifacts: [{ unavailable: 'not_a_regular_file' }], comparison: { result: 'inconclusive' } }
    ])
  })
})

const INTERFACE = rubricOf([{ ...SOURCES, evidence: ['screenshot'] }], {
  pairwise: true,
  artifacts: [{ id: 'screen', kind: 'screenshot', path: 'screen.png' }]
})

it('prefers one of two interface versions by the pictures Git kept of each', async () => {
  const run = vi.fn<LoopEvaluatorCli['run']>(async ({ input }) => {
    const { prompt, pictures } = readAssessorInput(input)
    const shown = pictures.slice(0, -1)
    const evidence = [{ artifactId: 'screen', quote: 'a legend under the chart' }]
    const preferred = shown[0]?.equals(OTHER_SCREEN) ? 'first' : 'second'
    const answer = shown.length === 2 ? { preferred, evidence } : { score: 1, evidence }
    const control = squaresShown(pictures.at(-1) ?? Buffer.alloc(0))
    const nonce = /RESULT-([0-9a-f]+):/.exec(prompt)?.[1]
    return {
      ok: true,
      stdout: `RESULT-${nonce}: ${JSON.stringify({ sources: answer, _control: control })}`,
      picturesShown: pictures.length
    }
  })
  const h = createHarness({ config: improving(INTERFACE) })
  const { workspace } = targets()
  const keep = async (screen: Buffer): Promise<string> => {
    await writeFile(join(root, 'screen.png'), screen)
    return `tree:${(await snapshotWorkingTree(workspace))?.treeId}`
  }
  const incumbent = await keep(SCREEN)
  const input = await keep(OTHER_SCREEN)
  // what is judged is what Git kept, not what lies there now
  await writeFile(join(root, 'screen.png'), 'no picture any more')
  const runGitBytes = async (args: string[]): Promise<Buffer> =>
    (await execFileAsync('git', args, { cwd: root, encoding: 'buffer' })).stdout
  const measured = await createLoopRubricAssessor({ database: h.database, cli: { run } }).compare({
    loop: h.row(),
    signalId: 'comparison',
    rubric: INTERFACE,
    objectiveRevision: 1,
    scope: 'loop',
    iteration: ITERATION,
    input,
    targets: { ...targets(), workspace: { ...workspace, runGitBytes } },
    compare: { incumbent: { iteration: null, input: incumbent }, baseline: incumbent },
    meter: UNMETERED_CALLS,
    signal: new AbortController().signal
  })

  expect(measured.value).toEqual({ kind: 'comparison', result: 'candidate' })
  expect(run).toHaveBeenCalledTimes(4)
})

it('neither prefers nor passes one of two interface versions without its screenshot', async () => {
  const rubric = INTERFACE
  const cli = assessorPreferring(clearest)
  const { args, assessor, measured } = await compare(cli, [PLAIN, CLEAR], { rubric })
  const { compare: _versions, ...judged } = args
  expect([
    measured.value.kind,
    (await assessor.assess({ ...judged, constraints: [], checks: [] })).value.kind
  ]).toEqual(['unknown', 'unknown'])
  expect(cli.run).not.toHaveBeenCalled()
})

describe('an Improve loop that compares versions', () => {
  /** A real driver, store, assessor and repository; only the agent, metric and model are scripted. */
  async function start(cli: LoopEvaluatorCli, texts: string[], readings: number[]) {
    await version(PLAIN)
    const h = createHarness({
      paid: true,
      config: { ...improving(), caps: { maxIterations: texts.length } },
      checks: readings.map((value) => ({ ...PASS, stdoutTail: `${value}\n` }))
    })
    const assessor = createLoopRubricAssessor({ database: h.database, cli })
    const tools: LoopEvidenceTools = h.tools
    tools.snapshotTree = snapshotWorkingTree
    tools.diffTrees = diffSnapshots
    tools.compareVersions = assessor.compare
    h.deps.targets = async () => targets()
    h.observeIteration.mockImplementation(async () => {
      await writeFile(join(root, 'brief.md'), texts.shift() ?? PLAIN)
      h.state.clock += 1000
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.run()
    const comparisons = h.store
      .listObservations('loop-1')
      .flatMap(({ signalId, value }: LoopObservation) => (signalId === 'comparison' ? [value] : []))
    return { h, assessor, comparisons }
  }

  it('counts a preferred version as progress and pays for each call from the work budget', async () => {
    const { h, comparisons } = await start(assessorPreferring(clearest), [CLEAR], [100, 100])

    expect(comparisons).toEqual([{ kind: 'comparison', result: 'candidate' }])
    expect(h.store.listDecisions('loop-1').at(-1)?.explanation).toMatchObject({
      outcome: 'capped',
      progress: 'progress',
      best: { value: 100, iteration: null }
    })
    expect(h.attempts.report(h.row()).attempts).toMatchObject([{ disposition: 'advanced' }])
    const calls = Object.values(h.ledger.read(h.row()).state.operations).filter(
      ({ request }) => request.kind === 'evaluator'
    )
    expect(calls.map(({ request }) => request.pool)).toEqual(['work', 'work', 'work', 'work'])
  })

  it('leaves a measured gain or loss to the metric, without a model call', async () => {
    const cli = assessorPreferring(clearest)
    const { h, comparisons } = await start(cli, [CLEAR, PLAIN], [100, 80, 120])

    expect(comparisons).toEqual([])
    expect(cli.run).not.toHaveBeenCalled()
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { disposition: 'advanced' },
      { disposition: 'regressed' }
    ])
  })

  it("shows people the comparison, and the loop's own agent only that it was made", async () => {
    const { h, assessor } = await start(assessorPreferring(clearest), [CLEAR], [100, 100])
    const [detail] = createAdaptiveIterationDetails({
      store: h.store,
      judgments: assessor.judgments
    })(h.row()).values()

    expect(JSON.stringify(detail)).toContain('SECRET-RATIONALE')
    expect(h.prompts.every(({ prompt }) => !prompt.includes('SECRET-RATIONALE'))).toBe(true)
    const hidden = detail && JSON.stringify(withoutAssessorWords(detail))
    expect(hidden).toContain('"result":"candidate"')
    expect(hidden).not.toContain('SECRET-RATIONALE')
    expect(hidden).not.toContain('"preferred"')
  })
})
