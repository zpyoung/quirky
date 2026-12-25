import { describe, expect, it } from 'vitest'
import { HUMAN } from '../issues-fixtures'
import { SYSTEM_ORIGIN } from './workflow-engine-context'
import {
  bugFixAt,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflow-engine-fixtures'
import {
  isPlanFailure,
  pinPrepared,
  pinnedDefinition,
  preparePlan,
  type PreparedPlan
} from './workflow-plan'

function pin(
  h: WorkflowHarness,
  prepared: PreparedPlan
): { result: 'pinned' | 'stale'; applied: string[] } {
  const applied: string[] = []
  const { value } = h.service.writeForWorkflow(SYSTEM_ORIGIN, (scope) =>
    pinPrepared(scope, prepared, (_scope, plan) => {
      applied.push(plan.hash)
    })
  )
  return { result: value, applied }
}

function countRows(
  h: WorkflowHarness,
  table: 'workflow_pipeline_snapshots' | 'workflow_offers'
): number {
  return Number(h.store.connection().prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()?.total)
}

async function setup() {
  const h = workflowHarness({ bind: false })
  const uid = h.saveWorkflow(hotBugs())
  const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
  const run = h.onlyRun()
  const prepare = (runId: string | null = run.id) =>
    preparePlan(h.ctx, {
      issueUid: issue.uid,
      workflowUid: uid,
      workflowRev: 1,
      stepId: 'fix',
      runId
    })
  return { h, uid, issue, run, prepare }
}

describe('prepare, then pin', () => {
  it('rejects a stale plan hash or replaced snapshot before calling the provider', async () => {
    const { h, prepare } = await setup()
    const prepared = await prepare()
    pin(h, prepared)
    const plan = prepared.plan
    if (isPlanFailure(plan)) {
      throw new Error('expected a plan')
    }
    const db = h.store.connection()
    expect(() => pinnedDefinition(db, { ...plan, repoId: 'another-repo' })).toThrow(/not stored/)
    db.exec(`UPDATE workflow_pipeline_snapshots SET definition_json =
      json_set(definition_json, '$.description', 'changed after review')`)
    expect(() => pinnedDefinition(db, plan)).toThrow(/not stored/)
  })

  it('writes nothing when the issue was edited between prepare and pin', async () => {
    const { h, issue, prepare } = await setup()
    const prepared = await prepare()
    expect(isPlanFailure(prepared.plan)).toBe(false)

    await h.service.update({ id: issue.id, title: 'Lock leak, renamed' }, HUMAN)
    const { result, applied } = pin(h, prepared)

    expect(result).toBe('stale')
    expect(applied).toEqual([])
    expect(countRows(h, 'workflow_pipeline_snapshots')).toBe(0)
  })

  it('writes nothing when the step moved on between prepare and pin', async () => {
    const { h, prepare, run } = await setup()
    const prepared = await prepare()

    h.engine.bindPorts(h.ports)
    await h.settle()
    expect(h.detail(run.id).state).toBe('pending')
    const offers = countRows(h, 'workflow_offers')
    const { result, applied } = pin(h, prepared)

    expect(result).toBe('stale')
    expect(applied).toEqual([])
    expect(countRows(h, 'workflow_offers')).toBe(offers)
  })

  it('writes nothing when the open offer was superseded between prepare and pin', async () => {
    const { h, prepare, run } = await setup()
    h.engine.bindPorts(h.ports)
    await h.settle()
    const prepared = await prepare()
    expect(prepared.basis.offerId).not.toBeNull()

    h.changePipeline(bugFixAt('changed'))
    await h.settle()
    expect(h.engine.runSummary(run.id).offer?.id).not.toBe(prepared.basis.offerId)
    const { result, applied } = pin(h, prepared)

    expect(result).toBe('stale')
    expect(applied).toEqual([])
  })

  it('pins the definition that was prepared when the library changes before the pin', async () => {
    const { h, prepare } = await setup()
    const prepared = await prepare()
    const hash = isPlanFailure(prepared.plan) ? '' : prepared.plan.hash

    h.library[0] = bugFixAt('edited after prepare')
    const { result, applied } = pin(h, prepared)

    expect(result).toBe('pinned')
    expect(applied).toEqual([hash])
    if (isPlanFailure(prepared.plan)) {
      throw new Error('expected a plan')
    }
    expect(pinnedDefinition(h.store.connection(), prepared.plan).description).toBe('')
  })
})

it("plans a new workstream without the issue kind's default pipeline", async () => {
  const h = workflowHarness({ bind: false })
  const uid = h.saveWorkflow(
    hotBugs({ steps: { fix: { type: 'action', action: 'new_workstream', done: 'end' } } })
  )
  const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
  const { plan, pipeline } = await preparePlan(h.ctx, {
    issueUid: issue.uid,
    workflowUid: uid,
    workflowRev: 1,
    stepId: 'fix',
    runId: null
  })

  expect(pipeline).toBeNull()
  expect(plan).toMatchObject({
    pipelineId: null,
    summary: 'New workstream · no pipeline · quirky/main · claude orchestrator'
  })
})

describe('no base branch from the step or the host', () => {
  async function runWithoutBase(action: 'worktree_run' | 'new_workstream') {
    const h = workflowHarness()
    h.ports.planning.baseRefFor = async () => null
    h.saveWorkflow(hotBugs({ steps: { fix: { type: 'action', action, done: 'end' } } }))
    await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()
    return { h, run: h.onlyRun() }
  }

  it('leaves the base of a new workstream to the host', async () => {
    const { h, run } = await runWithoutBase('new_workstream')
    expect(run.offer?.plan?.summary).toBe(
      'New workstream · no pipeline · quirky (default branch) · claude orchestrator'
    )

    await h.approve(run.id)

    expect(h.detail(run.id).state).toBe('active')
    expect(h.launchers.newWorkstream.plans).toMatchObject([
      { repoId: 'repo-quirky', baseRef: null }
    ])
  })

  it('fails a worktree run before asking for approval', async () => {
    const { h, run } = await runWithoutBase('worktree_run')

    expect(run).toMatchObject({
      state: 'failed',
      offer: null,
      failure: { reason: "Worktree runs aren't supported for Git projects yet" }
    })
    expect(h.launchers.worktreeRun.launched).toEqual([])
  })
})

describe('starting runs by hand', () => {
  async function twoIssues() {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs())
    const first = await h.fileIssue('First', { priority: 'low' })
    const second = await h.fileIssue('Second', { priority: 'low' })
    const previews = await h.engine.previewRuns({
      workflowUid: uid,
      issueUids: [first.uid, second.uid]
    })
    return { h, uid, first, second, previews }
  }

  it('starts none when one item no longer matches what was previewed', async () => {
    const { h, uid, first, second, previews } = await twoIssues()

    await expect(
      h.engine.startRuns(
        {
          workflowUid: uid,
          workflowRev: 1,
          items: [
            { issueUid: first.uid, stepId: 'fix', planHash: previews[0].plan?.hash ?? null },
            { issueUid: second.uid, stepId: 'fix', planHash: 'not-the-previewed-hash' }
          ]
        },
        HUMAN
      )
    ).rejects.toMatchObject({
      code: 'conflict',
      details: { reason: 'preview_stale', items: [{ issueUid: second.uid }] }
    })
    expect(h.allRuns()).toEqual([])
  })

  it('refuses a start for a workflow revision that is no longer live', async () => {
    const { h, uid, first, previews } = await twoIssues()

    await expect(
      h.engine.startRuns(
        {
          workflowUid: uid,
          workflowRev: 2,
          items: [{ issueUid: first.uid, stepId: 'fix', planHash: previews[0].plan?.hash ?? null }]
        },
        HUMAN
      )
    ).rejects.toMatchObject({ details: { reason: 'preview_stale' } })
    expect(h.allRuns()).toEqual([])
  })

  it('refuses a start when the previewed plan changed with the library', async () => {
    const { h, uid, first, previews } = await twoIssues()
    h.changePipeline(bugFixAt('rev 2'))

    await expect(
      h.engine.startRuns(
        {
          workflowUid: uid,
          workflowRev: 1,
          items: [{ issueUid: first.uid, stepId: 'fix', planHash: previews[0].plan?.hash ?? null }]
        },
        HUMAN
      )
    ).rejects.toMatchObject({ details: { reason: 'preview_stale' } })
    expect(h.allRuns()).toEqual([])
  })

  it('refuses to run a workflow that was archived', async () => {
    const { h, uid, first, previews } = await twoIssues()
    h.engine.revisions.setArchived({ workflowUid: uid, archived: true, byUser: true }, HUMAN)

    await expect(
      h.engine.startRuns(
        {
          workflowUid: uid,
          workflowRev: 1,
          items: [{ issueUid: first.uid, stepId: 'fix', planHash: previews[0].plan?.hash ?? null }]
        },
        HUMAN
      )
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      details: { reason: 'workflow_not_runnable' }
    })
  })

  it('reports a closed issue as not startable and refuses to start it', async () => {
    const { h, uid, first, second, previews } = await twoIssues()
    await h.service.update({ id: first.id, status: 'done' }, HUMAN)
    await h.service.update({ id: second.id, status: 'canceled', cancelReason: 'wont_do' }, HUMAN)
    await h.settle()

    const closed = await h.engine.previewRuns({
      workflowUid: uid,
      issueUids: [first.uid, second.uid]
    })
    expect(closed).toMatchObject([
      { startable: false, blockedBy: 'the issue is closed', plan: null },
      { startable: false, blockedBy: 'the issue is closed', plan: null }
    ])

    await expect(
      h.engine.startRuns(
        {
          workflowUid: uid,
          workflowRev: 1,
          items: [{ issueUid: first.uid, stepId: 'fix', planHash: previews[0].plan?.hash ?? null }]
        },
        HUMAN
      )
    ).rejects.toMatchObject({
      details: {
        reason: 'preview_stale',
        items: [{ issueUid: first.uid, reason: 'the issue is closed' }]
      }
    })
    expect(h.allRuns()).toEqual([])
  })
})
