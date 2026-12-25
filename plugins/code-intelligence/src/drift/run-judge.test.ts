import { expect, it } from 'vitest'
import { driftCaseWorkspace } from '../fixtures/drift-case-workspace'
import { DRIFT_CASES, exportOfCase, type DriftCase } from '../fixtures/drift-cases'
import { LOOP_SESSION, LOOP_WORKSPACE } from '../fixtures/interrupted-loop-workspace'
import { FlowBudget, type FlowBudgetOptions } from '../flow/flow-budget'
import { indexOf } from '../mapping/mapping-answer'
import { ApprovedObligations } from '../mapping/obligations'
import { readApprovedScope } from '../mapping/requirement-provider'
import { observedName } from '../observation/run-binding'
import { comparableRuns, type ComparableRun } from './comparable-runs'
import { RunJudge, type JudgedRun } from './run-judge'

const caseOf = (id: number): DriftCase => DRIFT_CASES.find((one) => one.id === id)!

/** The rule of a case, the runs there are to compare, and what holds one against the other. */
async function setup(one: DriftCase) {
  const workspace = await driftCaseWorkspace(one)
  const { host, directory, approval } = workspace
  const { projectKey, workspaceId } = host
  const context = host.context(directory)
  const open = await workspace.open()
  const question = { context, open, projectKey }
  const scope = await readApprovedScope(context, projectKey, approval.objectiveId)
  const [link] = open.mappings!.ofObjective(projectKey, approval.objectiveId)
  const rule = { ...link!, expects: link!.expects! }
  const runs = async () => {
    const listed = await open.observations.status(context, projectKey, {})
    const indexes = { asked: indexOf(question, { workspaceId })!, before: null }
    const approvals = listed.status === 'ok' ? listed.approvals : []
    return comparableRuns(approvals, indexes, open.store, projectKey).runs
  }
  const judged = async (
    listed?: ComparableRun[],
    budget?: FlowBudgetOptions
  ): Promise<JudgedRun[]> => {
    const judge = new RunJudge(question, new ApprovedObligations(scope!), new FlowBudget(budget))
    return Promise.all((listed ?? (await runs())).map((run) => judge.judge(rule, run)))
  }
  const name = (value: string) => observedName(projectKey, 'operation', value)
  return { ...workspace, open, projectKey, judged, runs, name }
}

const said = ({ result, doubts }: JudgedRun) => [result, doubts.map(({ reason }) => reason)]

it.each(DRIFT_CASES)('case $id: $covers', async (one) => {
  const { judged, name } = await setup(one)
  const [answer] = await judged()
  const { result, doubts, repeated, earlierCode } = one.expected
  if (!answer) {
    expect(one.expected).toMatchObject({ result: 'unknown', doubts: ['no_run'] })
    return
  }
  expect(said(answer)).toEqual([result, doubts])
  expect(answer.repeated).toMatchObject(
    repeated.map(({ operation, completions }) => ({ operation: name(operation), completions }))
  )
  expect(answer.linked?.confirmedForEarlierCode ?? false).toBe(earlierCode)
})

type SpanOfCase = DriftCase['programs'][number]['spans'][number]

/** The same case with other spans, each changed or left as it is. */
const respanned = (one: DriftCase, edit: (spans: SpanOfCase[]) => SpanOfCase[]): DriftCase => ({
  ...one,
  programs: one.programs.map((program) => ({ ...program, spans: edit(program.spans) }))
})
const lastSpan = (one: DriftCase, change: Partial<SpanOfCase>): DriftCase =>
  respanned(one, (spans) => [...spans.slice(0, -1), { ...spans.at(-1)!, ...change }])

/** The one fact that leaves each of these cases open, changed so that nothing does. */
const SETTLED: Record<number, (one: DriftCase) => DriftCase> = {
  6: (one) => lastSpan(one, { parent: undefined }),
  7: (one) => lastSpan(one, { parent: undefined }),
  9: (one) => lastSpan(one, { parent: undefined }),
  10: (one) => respanned(one, ([first]) => [first!, { ...first!, sequence: 2 }]),
  12: (one) => respanned(one, (spans) => spans.map((span) => ({ ...span, operation: 'loop-1:1' }))),
  13: (one) => ({ ...one, copied: {} }),
  14: (one) => lastSpan(one, { built: undefined, step: 'loop.send-prompt' }),
  15: (one) => lastSpan(one, { source: { path: LOOP_SESSION, symbol: 'sendAgentPrompt' } }),
  16: (one) => lastSpan(one, { status: 'ok' }),
  17: (one) => lastSpan(one, { status: 'ok' }),
  22: (one) => ({ ...one, scenario: undefined }),
  23: (one) => ({ ...one, environment: 'ci' }),
  24: (one) => ({ ...one, erased: false }),
  25: (one) => ({ ...one, commit: 'a'.repeat(40) }),
  // Without the later edits, number two is still the function that the rule is for.
  26: (one) => ({ ...one, files: one.confirmedFiles }),
  27: (one) => ({ ...one, withoutSteps: false })
}

it('settles every open case but the recorded ones here', () => {
  const open = DRIFT_CASES.filter(({ expected }) => expected.result === 'unknown')
  expect(open.filter(({ recorded }) => !recorded).map(({ id }) => id)).toEqual(
    Object.keys(SETTLED).map(Number)
  )
})

it.each(Object.entries(SETTLED))('flags case %s once its doubt is gone', async (id, settle) => {
  const { judged } = await setup(settle(caseOf(Number(id))))
  expect(await judged()).toMatchObject([{ result: 'counterexample' }])
})

it('flags only the operation that completed twice beside one that recovered', async () => {
  const { judged, name, open, projectKey, runs } = await setup({
    ...caseOf(1),
    recorded: 'duplicated'
  })
  const [run] = await runs()
  const [answer] = await judged()
  expect(answer).toMatchObject({
    result: 'counterexample',
    doubts: [{ reason: 'retried' }],
    retries: [
      { operation: name('loop-1:1'), insideCompleted: false, effectOfFailure: 'uncertain' }
    ],
    read: { spans: { held: 6, expected: 6 }, complete: true, conflicts: 0 }
  })
  const spans = open.observations.run(projectKey, run!.approvalId, undefined, 10)
  const [failed, , completed, , first, second] = typeof spans === 'string' ? [] : spans.spans
  expect(answer!.retries).toMatchObject([{ failed: [failed!.id], completed: completed!.id }])
  expect(answer!.repeated).toEqual([
    {
      operation: name('loop-1:2'),
      completions: 2,
      attempts: [
        { span: first!.id, sequence: 5, outcome: 'reported_ok', startedAfter: [] },
        {
          span: second!.id,
          sequence: 6,
          outcome: 'reported_ok',
          startedAfter: [{ span: first!.id, basis: ['sequence'] }]
        }
      ],
      omitted: 0
    }
  ])
  const { path, contentDigest } = answer!.linked!.now
  expect(path).toBe(LOOP_SESSION)
  expect(contentDigest).toBe(open.store.module(run!.index!.partition, path)?.contentDigest)
})

it('says that a step inside the failed attempt completed', async () => {
  const [answer] = await (await setup(caseOf(2))).judged()
  expect(answer).toMatchObject({
    retries: [{ insideCompleted: true }],
    read: { spans: { held: 4, expected: 5 }, complete: false }
  })
})

it('never adds up the completions of two runs', async () => {
  const one = caseOf(4)
  const { judged, record, binding } = await setup(one)
  const next = { ...binding, run: 'case-4-again' }
  await record(next, exportOfCase(one, next))
  expect((await judged()).map(said)).toEqual([
    ['none_seen', []],
    ['none_seen', []]
  ])
})

const EVENTS = 'src/main/fork-loops/loop-events.ts'
const listening = (...calls: string[]): Record<string, string[]> => ({
  [EVENTS]: [
    'export function listenToLoop(runtime) {',
    ...calls.map((call) => `  runtime.on('ready', async () => { await runtime.${call}('tidy') })`),
    '}',
    ''
  ]
})

it.each([
  { title: 'the only one', calls: ['sendAgain'], said: ['counterexample', []] },
  { title: 'one of two', calls: ['sendAgain', 'draw'], said: ['unknown', ['code_ambiguous']] },
  { title: 'gone', calls: [], said: ['unknown', ['code_not_found']] }
])('finds a changed function by its name when it is $title', async ({ calls, said: wanted }) => {
  const linked = { path: EVENTS, symbol: 'listenToLoop>@on' }
  const { judged } = await setup({
    ...caseOf(3),
    linked,
    confirmedFiles: listening('send'),
    files: listening(...calls),
    steps: [{ id: 'loop.send-prompt', ...linked }]
  })
  const [answer] = await judged()
  expect(said(answer!)).toEqual(wanted)
  expect(answer!.linked?.confirmedForEarlierCode).toBe(calls.length === 1 ? true : undefined)
})

it('reads nothing of a run that was erased after it was listed, or past its limits', async () => {
  const { judged, tool, approvalId, runs } = await setup(caseOf(3))
  const listed = await runs()
  expect((await judged(listed, { sourceBytes: 0 })).map(said)).toEqual([
    ['unknown', ['limit_reached']]
  ])
  await tool('erase_observations', { approvalId })
  const [answer] = await judged(listed)
  expect(answer).toMatchObject({ doubts: [{ reason: 'runs_unavailable' }], read: null })
  expect(await runs()).toEqual([])
})

it('leaves a callback of the linked function open, since one call can run it more than once', async () => {
  const call = "  await runtime.sendTerminalAgentPrompt('tidy')\n"
  const text = LOOP_WORKSPACE[LOOP_SESSION].replace(
    call,
    `  await runtime.exclusive(async () => {\n  ${call}  })\n`
  )
  expect(text).not.toBe(LOOP_WORKSPACE[LOOP_SESSION])
  const file = { [LOOP_SESSION]: text.split('\n') }
  const [program] = caseOf(3).programs
  const span = (sequence: number, operation: string, symbol: string) => ({
    ...program!.spans[0]!,
    sequence,
    operation,
    step: undefined,
    source: { path: LOOP_SESSION, symbol }
  })
  const { judged } = await setup({
    ...caseOf(3),
    files: file,
    confirmedFiles: file,
    programs: [
      {
        ...program!,
        expected: 3,
        spans: [
          span(1, 'loop-1:0', 'sendAgentPrompt'),
          span(2, 'loop-1:1', 'sendAgentPrompt>@exclusive'),
          span(3, 'loop-1:1', 'sendAgentPrompt>@exclusive')
        ]
      }
    ]
  })
  const [answer] = await judged()
  expect(said(answer!)).toEqual(['unknown', ['place_ambiguous']])
})
