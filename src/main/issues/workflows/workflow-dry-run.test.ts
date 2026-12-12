import { describe, expect, it } from 'vitest'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'
import { serializeWorkflow } from '../../../shared/issues/workflows/workflow-yaml'
import { QUIRKY_KEY } from '../issues-fixtures'
import {
  agentOnBranch,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflow-engine-fixtures'

const PLAN_TEXT = 'Worktree run · bug-fix · quirky/main · claude orchestrator'

function fullPath(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return hotBugs({
    start: 'triage',
    steps: {
      triage: { type: 'condition', when: { labelsAny: ['needs-design'] }, yes: 'end', no: 'fix' },
      fix: {
        type: 'action',
        action: 'worktree_run',
        pipeline: 'bug-fix',
        done: 'merge',
        failed: 'end'
      },
      merge: { type: 'wait', for: 'pr_merged', timeout: '14d', met: 'gap', notMet: 'end' },
      gap: { type: 'issue_action', file: { kind: 'test_gap', title: 'Test the fix' }, next: 'end' }
    },
    ...overrides
  })
}

function notifyOnUrgent(): WorkflowDefinition {
  return hotBugs({
    id: 'notify-urgent',
    name: 'Notify on urgent',
    claimsIssue: false,
    trigger: { type: 'issue', match: { priority: ['urgent'] }, acceptAutomationFiled: false },
    start: 'tell',
    steps: { tell: { type: 'notify', to: ['desktop'], next: 'end' } }
  })
}

function testWith(
  h: WorkflowHarness,
  issueUid: string,
  extra: { slug?: string; yaml?: string; assume?: Record<string, string> } = {}
) {
  return h.engine.testWorkflow({
    projectKey: QUIRKY_KEY,
    slug: extra.slug ?? 'hot-bugs',
    issueUid,
    ...(extra.yaml === undefined ? {} : { yaml: extra.yaml }),
    ...(extra.assume === undefined ? {} : { assume: extra.assume })
  })
}

function tableCounts(h: WorkflowHarness): number[] {
  return ['workflow_runs', 'workflow_steps', 'workflow_offers', 'workflow_events', 'issues'].map(
    (table) =>
      Number(h.store.connection().prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()?.total)
  )
}

describe('Test workflow', () => {
  it('explains the path, the approval card and the cap, and starts nothing', async () => {
    const h = workflowHarness()
    h.saveWorkflow(fullPath())
    const issue = await h.fileIssue('Lock leak', { priority: 'low' })

    const result = await testWith(h, issue.uid)

    expect(result.path.map(({ stepId, output }) => ({ stepId, output }))).toEqual([
      { stepId: 'triage', output: 'no' },
      { stepId: 'fix', output: 'done' },
      { stepId: 'merge', output: 'met' },
      { stepId: 'gap', output: 'next' }
    ])
    expect(result.path[0].explanation).toBe('labelled needs-design: no → No')
    expect(result.path[1].explanation).toBe(`${PLAN_TEXT}, assumed done`)
    expect(result.path[2].explanation).toBe(
      'Waits for the pull request to merge, up to 14d, assumed met'
    )
    expect(result.path[3].explanation).toBe('files a test_gap issue "Test the fix"')
    expect(result.approval).toEqual({ mode: 'ask', summary: PLAN_TEXT })
    expect(result.cap).toBe('0 of 1 active, so it would start at once')
    expect(h.launchers.worktreeRun.launched).toEqual([])
  })

  it('writes nothing', async () => {
    const h = workflowHarness()
    h.saveWorkflow(fullPath())
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()
    const counts = tableCounts(h)
    const revision = h.store.revision()

    await testWith(h, issue.uid)
    await testWith(h, issue.uid, { assume: { fix: 'failed' } })

    expect(tableCounts(h)).toEqual(counts)
    expect(h.store.revision()).toBe(revision)
    expect(h.launchers.worktreeRun.launched).toEqual([])
  })

  it('names the winner, and the workflows that also run', async () => {
    const h = workflowHarness()
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    h.saveWorkflow(fullPath())
    h.saveWorkflow(notifyOnUrgent())

    const result = await testWith(h, issue.uid)

    expect(result.winner).toEqual({ slug: 'hot-bugs', position: 1, matching: 2 })
    expect(result.alsoRuns).toEqual(['Notify on urgent'])
    expect(result.skip).toBeNull()
  })

  it('reports a skip for a claim another run already holds', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.saveWorkflow(hotBugs({ id: 'second-look', name: 'Second look' }), { enable: false })
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()

    const result = await testWith(h, issue.uid, { slug: 'second-look' })

    expect(result.skip).toBe('Skipped: already being worked by Hot bugs')
    expect(result.winner).toBeNull()
  })

  it('says when the issue does not match the trigger, and still shows the path', async () => {
    const h = workflowHarness()
    h.saveWorkflow(fullPath())
    const issue = await h.fileIssue('Small thing', { priority: 'low' })

    const result = await testWith(h, issue.uid)

    expect(result.skip).toBe(
      "This issue doesn't match the trigger now, so only a manual run would start it"
    )
    expect(result.winner).toBeNull()
    expect(result.path).toHaveLength(4)
  })

  it('counts the cap the way the gate does: the workflow cap first, then the line', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs({ approval: 'auto' }))
    const first = await h.fileIssue('First', { priority: 'urgent' })
    await h.settle()
    expect(h.runOf(first.id).state).toBe('active')
    const other = await h.fileIssue('Other', { priority: 'low' })

    const result = await testWith(h, other.uid)

    expect(result.cap).toBe('1 of 1 active, so it would queue 1st in line')
  })

  it('says a free slot starts the run at once', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Lock leak', { priority: 'low' })

    expect((await testWith(h, issue.uid)).cap).toBe('0 of 1 active, so it would start at once')
  })

  it('follows the failed path for a step assumed to fail', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs({
        steps: {
          fix: {
            type: 'action',
            action: 'worktree_run',
            pipeline: 'bug-fix',
            done: 'end',
            failed: 'alert'
          },
          alert: { type: 'notify', to: ['desktop', 'mobile'], next: 'end' }
        }
      })
    )
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })

    const result = await testWith(h, issue.uid, { assume: { fix: 'failed' } })

    expect(result.path.map(({ stepId, output }) => `${stepId}:${output}`)).toEqual([
      'fix:failed',
      'alert:next'
    ])
  })

  it('shows an automatic approval as auto', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs({ approval: 'auto' }))
    const issue = await h.fileIssue('Lock leak', { priority: 'low' })

    expect((await testWith(h, issue.uid)).approval).toEqual({ mode: 'auto', summary: PLAN_TEXT })
  })

  it('holds a run for the branch its issue was filed from, unless that is the base', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const onBranch = await h.fileIssue('From a branch', {
      priority: 'urgent',
      actor: agentOnBranch('feature/lock')
    })
    const onBase = await h.fileIssue('From main', {
      priority: 'urgent',
      actor: agentOnBranch('main')
    })

    const held = await testWith(h, onBranch.uid)
    const free = await testWith(h, onBase.uid)

    expect(held.guard).toBe('Filed on branch feature/lock')
    expect(held.hold).toBe('Waiting for branch feature/lock to merge')
    expect(free.guard).toBe('Filed on main, so there is nothing to wait for')
    expect(free.hold).toBeNull()
  })

  it('tests an unsaved draft, and refuses one that would not save', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Lock leak', { priority: 'low' })
    const draft = serializeWorkflow(hotBugs({ approval: 'auto', maxActive: 3 }))

    const result = await testWith(h, issue.uid, { yaml: draft })

    expect(result.approval?.mode).toBe('auto')
    expect(result.cap).toBe('0 of 3 active, so it would start at once')
    await expect(testWith(h, issue.uid, { yaml: 'name: [unclosed' })).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })

  it('refuses an issue or a workflow that is not there', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Lock leak', { priority: 'low' })

    await expect(testWith(h, 'iss_missing')).rejects.toMatchObject({ code: 'not_found' })
    await expect(testWith(h, issue.uid, { slug: 'nothing-here' })).rejects.toMatchObject({
      code: 'not_found'
    })
  })
})
