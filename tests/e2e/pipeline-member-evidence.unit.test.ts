import { describe, expect, it, vi } from 'vitest'
import { runsGetResult } from '../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import { exportRunDetailV1 } from '../../plugins/pipelines/src/history/run-history'
import type { DeclaredTest } from '../../plugins/pipelines/src/engine/run-state'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { withStageCompletions } from '../../plugins/pipelines/src/history/stage-completion'
import { cleanState, head, project, ran, setupGateRun, queriedHead } from './pipeline-gate-fixtures'

const declaredTest = {
  memberKey: 'service',
  command: 'pnpm test week-goal',
  testFilePath: 'src/week-goal.test.ts',
  contents: 'expect(goal).toBeNull()'
}
const pair: [string, 'git'][] = [
  ['service', 'git'],
  ['web', 'git']
]

async function reproduce(
  runSnapshot: GateExecutionPorts['runSnapshot'],
  declaration: Partial<DeclaredTest> = {}
) {
  const f = setupGateRun({ runSnapshot }, pair)
  const runId = await f.apply('bug-fix', 'reproduce')
  const advance = (stageId: string, test?: DeclaredTest) =>
    f.engine.advanceStage(project, { runId, stageId, declaredTest: test })
  const adv = await advance('reproduce', { ...declaredTest, ...declaration })
  return { ...f, runId, advance, adv }
}

const failsThenPasses = () =>
  vi
    .fn<GateExecutionPorts['runSnapshot']>()
    .mockResolvedValueOnce(ran(1, 'expected null'))
    .mockResolvedValueOnce(ran(1, 'expected null'))
    .mockResolvedValueOnce(ran(0))

describe('locked reproduction test', () => {
  it('runs only the declared workspace with the sent contents, then proves the fix with them', async () => {
    const run = failsThenPasses()
    const f = await reproduce(run)
    expect(f.adv.outcome).toBe('passed')
    expect((await f.advance('fix')).outcome).toBe('passed')

    const overlay = [{ relativePath: declaredTest.testFilePath, content: declaredTest.contents }]
    expect(run.mock.calls.map(([r]) => [r.workspaceId, r.baseRef, r.overlays])).toEqual([
      ['worktree:service', undefined, overlay],
      ['worktree:service', head, overlay],
      ['worktree:service', undefined, overlay]
    ])
    expect(f.read(f.runId).stages.fix!.lockedTest?.commitOid).toBe(head)
    f.db.close()
  })

  it.each([
    ['exit 127', ran(127, 'sh: vitest: command not found')],
    ['exit 126', ran(126, 'permission denied')],
    ['a missing package.json', ran(1, 'ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND')]
  ])('never counts %s as a failing test, at Reproduce or at base', async (_name, broken) => {
    const at = await reproduce(async () => broken)
    expect(at.adv.outcome).toBe('check-error')
    expect(at.read(at.runId).stages.reproduce!.attempts).toBe(0)
    at.db.close()

    const run = vi
      .fn<GateExecutionPorts['runSnapshot']>()
      .mockResolvedValueOnce(ran(1, 'expected null'))
      .mockResolvedValue(broken)
    const base = await reproduce(run)
    expect((await base.advance('fix')).outcome).toBe('check-error')
    base.db.close()
  })

  it('treats a timeout at base as a check error', async () => {
    const timedOut = { ...ran(null), timedOut: true }
    const f = await reproduce(
      vi
        .fn<GateExecutionPorts['runSnapshot']>()
        .mockResolvedValueOnce(ran(1, 'expected null'))
        .mockResolvedValue(timedOut)
    )
    expect((await f.advance('fix')).outcome).toBe('check-error')
    f.db.close()
  })

  it.each([
    ['a workspace outside the run', { memberKey: 'other' }],
    ['a blank command', { command: '  ' }],
    ['an empty path', { testFilePath: '' }],
    ['an escaping path', { testFilePath: '../x.test.ts' }],
    ['contents over 256 KB', { contents: 'x'.repeat(256 * 1024 + 1) }]
  ])('refuses %s before running anything', async (_name, declaration) => {
    const run = vi.fn<GateExecutionPorts['runSnapshot']>()
    const f = await reproduce(run, declaration)
    expect(f.adv.outcome).toBe('failed')
    expect(f.read(f.runId).stages.reproduce!.gateResults[0]?.reason).toBe('invalid_declared_test')
    expect(run).not.toHaveBeenCalled()
    f.db.close()
  })

  it('keeps the test for Fix when the owner approves a reproduction that could not run', async () => {
    const run = vi
      .fn<GateExecutionPorts['runSnapshot']>()
      .mockResolvedValue({ status: 'unavailable', reason: 'snapshot_failed' })
    const f = await reproduce(run)
    expect(f.adv.outcome).toBe('needs-approval')
    await f.answer(f.runId, 'reproduce', 'approve')
    expect(f.read(f.runId).stages.fix!.lockedTest).toMatchObject({
      memberKey: 'service',
      contents: declaredTest.contents
    })
    f.db.close()
  })

  it('asks the owner on the first Fix check after Reproduce was skipped', async () => {
    const f = await reproduce(async () => ran(127, 'sh: vitest: command not found'))
    await f.advance('reproduce')
    await f.advance('reproduce')
    await f.answer(f.runId, 'reproduce', 'skip')
    expect((await f.advance('fix')).outcome).toBe('needs-approval')
    expect(f.read(f.runId).stages.fix).toMatchObject({ attempts: 0 })
    f.db.close()
  })

  it.each([false, true])(
    'calls a retried reproduction verified, with hand-off approval %s',
    async (handoffApproval) => {
      const f = setupGateRun({ runSnapshot: async () => ran(1, 'expected null') }, pair)
      const current = f.library.get(project, 'bug-fix')!
      f.library.saveDefinition(project, {
        definition: {
          ...current.definition!,
          stages: current.definition!.stages.map((s) =>
            s.id === 'reproduce' ? { ...s, handoffApproval } : s
          )
        },
        expectedRevision: current.revision,
        actor: 'owner'
      })
      const runId = await f.apply('bug-fix', 'reproduce')
      const advance = (test?: DeclaredTest) =>
        f.engine.advanceStage(project, { runId, stageId: 'reproduce', declaredTest: test })
      expect((await advance()).outcome).toBe('failed')
      await advance(declaredTest)
      if (handoffApproval) {
        await f.answer(runId, 'reproduce', 'approve')
      }
      const detail = f.runs.history.getRunDetail(project, runId)
      expect(withStageCompletions(detail, f.read(runId))!.stages[0]?.completion).toEqual({
        kind: 'verified'
      })
      f.db.close()
    }
  )

  it('sends an older declaration without contents to the owner at both stages', async () => {
    const f = await reproduce(async () => ran(1), { contents: undefined })
    expect(f.adv.outcome).toBe('needs-approval')
    await f.answer(f.runId, 'reproduce', 'approve')
    expect((await f.advance('fix')).outcome).toBe('needs-approval')
    expect(f.read(f.runId).stages.fix!.gateResults.map((r) => r.reason)).toEqual([
      'missing_locked_test',
      'missing_locked_test'
    ])
    f.db.close()
  })
})

type Review = 'none' | 'unknown' | 'closed' | 'merged' | 'open'

async function draftPr(
  reviews: Record<string, Review>,
  required = false,
  changed: string[] = [],
  startAt: 'implement' | 'draft-pr' = 'implement'
) {
  let moved = false
  const f = setupGateRun(
    {
      readWorkspaceState: async (query) =>
        cleanState(
          moved && changed.includes(query.workspaceId.split(':')[1]!) ? 'b'.repeat(40) : head
        ),
      inspectRepository: async (query) => {
        const state = reviews[query.repoId]!
        return state === 'none' || state === 'unknown'
          ? { state }
          : {
              state,
              identity: { provider: 'github', repo: 'o/r', number: 1 },
              headSha: queriedHead(query)
            }
      }
    },
    Object.keys(reviews).map((key) => [key, 'git'])
  )
  const current = f.library.get(project, 'feature')!
  const stage = (id: string) => current.definition!.stages.find((s) => s.id === id)!
  f.library.saveDefinition(project, {
    definition: {
      ...current.definition!,
      stages: [
        { ...stage('implement'), inputs: [] },
        { ...stage('draft-pr'), required }
      ]
    },
    expectedRevision: current.revision,
    actor: 'owner'
  })
  const runId = await f.apply('feature', startAt)
  if (startAt === 'implement') {
    await f.engine.advanceStage(project, { runId, stageId: 'implement' })
  }
  moved = true
  const adv = await f.engine.advanceStage(project, { runId, stageId: 'draft-pr' })
  return { ...f, runId, adv, stage: f.read(runId).stages['draft-pr']! }
}

describe('draft PR evidence per workspace', () => {
  it('skips an optional stage when nothing changed, without calling it verified', async () => {
    const f = await draftPr({ service: 'none', web: 'none' })
    expect(f.adv.outcome).toBe('passed')
    expect(f.stage).toMatchObject({ status: 'skipped', passedBy: null })
    expect(f.stage.gateResults.map((r) => r.outcome)).toEqual(['skipped', 'skipped'])
    f.db.close()
  })

  it('passes when the only changed workspace has its PR and the other is unchanged', async () => {
    const f = await draftPr({ service: 'open', web: 'none' }, false, ['service'])
    expect(f.stage).toMatchObject({ status: 'passed', passedBy: 'gate' })
    f.db.close()
  })

  it('asks the owner when an optional stage starts the run, since work may be committed', async () => {
    const f = await draftPr({ service: 'none' }, false, [], 'draft-pr')
    expect(f.adv.outcome).toBe('needs-approval')
    expect(f.stage.gateResults[0]).toMatchObject({ outcome: 'unavailable', reason: 'no_changes' })
    f.db.close()
  })

  it.each([
    ['unchanged on a required stage', 'none', true, [], 'needs-approval'],
    ['in an unknown PR state', 'unknown', false, [], 'needs-approval'],
    ['unchanged with a closed PR', 'closed', false, [], 'failed'],
    ['unchanged with a merged PR', 'merged', false, [], 'failed'],
    ['changed without a PR', 'none', false, ['service'], 'failed']
  ] as const)('a workspace %s', async (_name, review, required, changed, outcome) => {
    const f = await draftPr({ service: review }, required, [...changed])
    expect(f.adv.outcome).toBe(outcome)
    f.db.close()
  })

  it('says how each stage was completed without changing the v1 export', async () => {
    const f = await draftPr({ service: 'unknown' }, false, [], 'draft-pr')
    await f.answer(f.runId, 'draft-pr', 'approve')
    const detail = f.runs.history.getRunDetail(project, f.runId)!
    expect(() => runsGetResult.parse(exportRunDetailV1(detail))).not.toThrow()
    const shown = withStageCompletions(detail, f.read(f.runId))!
    expect(shown.stages.at(-1)?.completion).toEqual({ kind: 'approved' })
    // stages before the starting one were never run.
    expect(shown.stages[0]?.completion).toEqual({
      kind: 'skipped',
      reason: 'Started at later stage'
    })
    f.db.close()
  })
})

describe('custom commands', () => {
  it('runs on an unchanged workspace', async () => {
    const run = vi.fn<GateExecutionPorts['runSnapshot']>().mockResolvedValue(ran(0))
    const f = setupGateRun({ runSnapshot: run }, pair)
    const runId = await f.apply('feature', 'implement')
    expect((await f.engine.advanceStage(project, { runId, stageId: 'implement' })).outcome).toBe(
      'passed'
    )
    expect(run).toHaveBeenCalledTimes(2)
    f.db.close()
  })
})
