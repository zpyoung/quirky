import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  comparisonPlan,
  openComparisonFixture,
  recorded,
  recording
} from '../../plugins/evaluations/src/contracts/reviewer-comparison-fixture'
import { smallCase } from '../../plugins/evaluations/src/contracts/dataset-fixture'
import type { EvaluationCase } from '../../plugins/evaluations/src/dataset/evaluation-case'
import type { Recording } from '../../plugins/evaluations/src/reviews/review-plan'
import { pipelineDefinitionSchema } from '../../plugins/pipelines/src/domain/pipeline-schema'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { runRecheckRecords } from '../../plugins/pipelines/src/replay/recheck-records'
import { createExecutionSnapshotsHost } from '../../src/main/plugins/plugin-execution-snapshot-owner'
import {
  createRepo,
  git,
  makeTempDir,
  removeTempDirs
} from '../../src/main/plugins/snapshot-repo-fixtures'
import { project, setupGateRun } from './pipeline-gate-fixtures'

afterEach(removeTempDirs)

const BROKEN = 'export const goal = () => 2\n'
const FIXED = 'export const goal = () => 1\n'
const LOCKED_TEST =
  "import { goal } from './answer.js'\nif (goal() !== 1) throw new Error(`goal is ${goal()}`)\n"

async function commit(repo: string, files: Record<string, string>): Promise<string> {
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(repo, path), text)
  }
  await git(repo, ['add', '-A'])
  await git(repo, ['commit', '-m', Object.keys(files).join(' ')])
  return git(repo, ['rev-parse', 'HEAD'])
}

/** Two repositories whose checks run in the host's real snapshots. Restoring is a Git reset. */
async function setupRepositories({ recheck }: { recheck: boolean }) {
  const [service, web] = [(await createRepo()).repoDir, (await createRepo()).repoDir]
  await commit(service, { 'package.json': '{ "type": "module" }', 'answer.js': BROKEN })
  await commit(web, { 'page.txt': 'one\n' })
  const host = createExecutionSnapshotsHost({
    profileDirectory: await makeTempDir('quirky-recheck-profile-'),
    resolveWorkspace: async (id) => ({
      kind: 'git',
      path: id === 'worktree:service' ? service : web,
      remote: false
    }),
    countActiveSessions: () => 0
  })
  const checked: string[] = []
  const hooks: { afterCheck: () => Promise<unknown> } = { afterCheck: async () => {} }
  const runSnapshot: GateExecutionPorts['runSnapshot'] = async (request) => {
    const result = await host.run(
      'quirky.pipelines',
      { timeoutSeconds: 60, ...request },
      new AbortController().signal
    )
    checked.push(`${request.workspaceId.split(':')[1]}${request.baseRef ? ' base' : ''}`)
    await hooks.afterCheck()
    return result
  }
  const f = setupGateRun({ readWorkspaceState: (query) => host.readState(query), runSnapshot }, [
    ['service', 'git'],
    ['web', 'git']
  ])
  const policy = recheck ? { recheck: { max: 5 } } : {}
  f.library.create(project, { id: 'repair', name: 'Repair', starter: 'blank', actor: 'owner' })
  f.library.saveDefinition(project, {
    definition: pipelineDefinitionSchema.parse({
      id: 'repair',
      name: 'Repair',
      stages: [
        {
          id: 'fix',
          name: 'Fix',
          prompt: 'Fix it.',
          required: true,
          gate: { kind: 'evidence', check: 'fails-at-base-passes-now' },
          ...policy
        },
        {
          id: 'build',
          name: 'Build',
          prompt: 'Build it.',
          required: true,
          gate: { kind: 'evidence', check: 'shell', command: 'git show --stat' },
          ...policy
        },
        {
          id: 'review',
          name: 'Review',
          prompt: 'Review it.',
          required: true,
          gate: { kind: 'reviewer' }
        },
        { id: 'deliver', name: 'Deliver', prompt: 'Ask.', gate: { kind: 'approval' } }
      ]
    }),
    expectedRevision: 1,
    actor: 'owner'
  })
  const runId = await f.apply('repair', 'fix')
  const advance = (stageId: string) =>
    f.engine.advanceStage(project, {
      runId,
      stageId,
      ...(stageId === 'fix'
        ? {
            declaredTest: {
              memberKey: 'service',
              command: 'node goal.test.js',
              testFilePath: 'goal.test.js',
              contents: LOCKED_TEST
            },
            lockedTestContents: LOCKED_TEST
          }
        : {})
    })
  const review = async (by = 'reviewer') => {
    await f.engine.recordReviewerVerdict(project, {
      runId,
      stageId: 'review',
      bySessionId: `tool:${by}`,
      status: 'pass',
      summary: 'Looks right.'
    })
    return advance('review')
  }
  /** What the call ran, so nothing repeated is missed. */
  const during = async <T>(work: () => Promise<T>) => {
    checked.length = 0
    const result = await work()
    return { result, ran: [...checked] }
  }
  const restore = (oid: string) => git(service, ['reset', '--hard', oid])
  const fixedAt = await commit(service, { 'answer.js': FIXED })
  const rechecks = () =>
    runRecheckRecords(f.read(runId), f.runs.replay.ledger.records(project, runId)).flatMap(
      (record) => (record.record === 'recheck' ? [record] : [])
    )
  return {
    ...f,
    runId,
    service,
    web,
    A: fixedAt,
    hooks,
    advance,
    review,
    during,
    restore,
    rechecks
  }
}

async function fixedAndBuilt({ recheck = true } = {}) {
  const f = await setupRepositories({ recheck })
  const first = await f.during(() => f.advance('fix'))
  expect(first).toMatchObject({
    result: { outcome: 'passed' },
    ran: ['service base', 'service']
  })
  expect((await f.advance('build')).outcome).toBe('passed')
  return f
}

/** The same commit as a review case; the recorded reviewer answers only for the input it saw. */
async function caseAt(repo: string, oid: string): Promise<EvaluationCase> {
  const text = await git(repo, ['show', `${oid}:answer.js`])
  const base = smallCase('goal', text.includes('1') ? 'clean-control' : 'defect')
  return {
    ...base,
    participant: {
      ...base.participant,
      change: { kind: 'files', files: [{ path: 'answer.js', text: `${text}\n` }] }
    }
  }
}

/** Reviews a commit with the recordings so far, and makes the ones that are missing. */
async function reviewInTrial(value: EvaluationCase, recordings: Recording[]) {
  const trial = async () => {
    const f = await openComparisonFixture([[value, 'development']])
    const reviewId = f.approve(comparisonPlan({ runner: recorded(recordings) }))
    await f.runs.advance(reviewId, () => true)
    const reviews = f.store.reviews(reviewId)
    f.db.close()
    return reviews
  }
  const missing = (await trial()).filter(({ reason }) => reason === 'no_recording')
  recordings.push(...missing.map(({ armId }) => recording(value, armId, [])))
  const reviews = await trial()
  expect(reviews.map(({ state }) => state)).toEqual(['completed', 'completed'])
  return missing.length
}

it('repeats exactly the same work in the gate and the reviewer trial from A to B and back', async () => {
  const f = await fixedAndBuilt()
  const recordings: Recording[] = []
  const trial = [await reviewInTrial(await caseAt(f.service, f.A), recordings)]
  const gate = [1]

  const B = await commit(f.service, { 'answer.js': BROKEN })
  const atB = await f.during(() => f.review())
  expect(atB.result).toMatchObject({
    outcome: 'failed',
    message: expect.stringContaining('goal is 2')
  })
  // Build changed with the same commit, so it runs once too; web and the base don't.
  expect(atB.ran).toEqual(['service', 'service'])
  gate.push(atB.ran.length)
  trial.push(await reviewInTrial(await caseAt(f.service, B), recordings))

  await f.restore(f.A)
  const back = await f.during(() => f.review('another-reviewer'))
  expect(back.result.outcome).toBe('passed')
  gate.push(back.ran.length)
  trial.push(await reviewInTrial(await caseAt(f.service, f.A), recordings))

  expect(trial.map((made) => made > 0)).toEqual([true, true, false])
  expect(gate.map((made) => made > 0)).toEqual(trial.map((made) => made > 0))
  expect(f.rechecks().map(({ stageId, outcome, to }) => [stageId, outcome, to])).toEqual([
    ['fix', 'failed', B],
    ['build', 'passed', B],
    ['fix', 'reused', f.A],
    ['build', 'reused', f.A]
  ])
  f.db.close()
})

it('leaves the same change to the owner, unchecked, without the policy', async () => {
  const f = await fixedAndBuilt({ recheck: false })
  await commit(f.service, { 'answer.js': BROKEN })
  const atB = await f.during(() => f.review())

  expect(atB).toMatchObject({ result: { outcome: 'needs-approval' }, ran: [] })
  expect(atB.result.message).toBeUndefined()
  f.db.close()
})

describe('what a real repair does to an accepted check', () => {
  it('runs nothing for an unchanged snapshot, and only the changed repository for the rest', async () => {
    const f = await fixedAndBuilt()
    expect(await f.during(() => f.review())).toMatchObject({
      result: { outcome: 'passed' },
      ran: []
    })
    await commit(f.web, { 'page.txt': 'two\n' })

    const delivered = await f.during(() => f.advance('deliver'))
    expect(delivered.ran).toEqual(['web'])
    // the review of web is out of date, and no check stands in for a reviewer.
    expect(delivered.result.outcome).toBe('needs-approval')
    expect(f.read(f.runId).stages.deliver!.decisions[0]).toMatchObject({ covers: ['review'] })
    f.db.close()
  })

  it('keeps the locked test when a repair rewrites it, and passes a repair that works', async () => {
    const f = await fixedAndBuilt()
    await commit(f.service, { 'answer.js': BROKEN, 'goal.test.js': 'process.exit(0)\n' })
    expect((await f.review()).outcome).toBe('failed')

    await commit(f.service, { 'answer.js': `// for the week page\n${FIXED}` })
    expect((await f.review()).outcome).toBe('passed')
    f.db.close()
  })

  it('never lets a check of B that ends after A came back advance A', async () => {
    const f = await fixedAndBuilt()
    const B = await commit(f.service, { 'answer.js': `${FIXED}// harmless\n` })
    f.hooks.afterCheck = () => f.restore(f.A)
    expect((await f.review()).outcome).toBe('check-error')
    f.hooks.afterCheck = async () => {}

    expect(f.read(f.runId).currentStageId).toBe('review')
    expect(f.rechecks()).toMatchObject([{ to: B, outcome: 'discarded' }])
    // the verdict was of B as well, so A still needs a review, but no check.
    expect((await f.advance('review')).outcome).toBe('failed')
    expect(await f.during(() => f.review())).toMatchObject({
      result: { outcome: 'passed' },
      ran: []
    })
    f.db.close()
  })
})
