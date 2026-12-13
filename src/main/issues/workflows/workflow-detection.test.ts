import { describe, expect, it } from 'vitest'
import { serializeWorkflow } from '../../../shared/issues/workflows/workflow-yaml'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'
import { createIssue } from '../issues-create'
import { HUMAN, QUIRKY_KEY, UNKNOWN_AGENT, agentActor } from '../issues-fixtures'
import { reserveIssueStart } from '../issues-claim'
import { requireIssue } from '../issues-row-mapping'
import { hotBugs, workflowHarness } from './workflow-engine-fixtures'

const notifyOnly = (overrides: Partial<WorkflowDefinition>): WorkflowDefinition => ({
  ...hotBugs(),
  start: 'tell',
  steps: { tell: { type: 'notify', to: ['desktop'], next: 'end' } },
  ...overrides
})

function triageBot(): WorkflowDefinition {
  return hotBugs({
    id: 'triage-bot',
    name: 'All bugs to triage bot',
    trigger: { type: 'issue', match: { kind: ['bug'] }, acceptAutomationFiled: false },
    start: 'handoff',
    steps: { handoff: { type: 'action', action: 'hand_to_bot', bot: 'scout', done: 'end' } }
  })
}

describe('detecting matches', () => {
  it('creates the automatic run when an issue starts matching, and says why', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(
      hotBugs({
        trigger: {
          type: 'issue',
          match: { kind: ['bug'], priority: ['high', 'urgent'], location: 'src/main/**' },
          acceptAutomationFiled: false
        }
      })
    )
    const issue = await h.fileIssue('Lock leak', {
      priority: 'medium',
      location: 'src/main/quirkyd/locks.ts'
    })
    expect(h.allRuns()).toEqual([])

    await h.raise(issue.id, 'urgent')

    const run = h.onlyRun()
    expect(run).toMatchObject({
      workflowName: 'Hot bugs',
      issueId: issue.id,
      origin: 'automatic',
      claiming: true,
      state: 'advancing',
      workflowRev: 1
    })
    expect(h.events().map((event) => event.summary)).toContain(
      'Workflow Hot bugs matched: priority raised to urgent'
    )
    const detail = await h.service.get({ id: issue.id })
    expect(detail.activity.some((entry) => entry.type === 'workflow')).toBe(true)
  })

  it('does not fire again for edits that keep the issue matching', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    expect(h.allRuns()).toHaveLength(1)

    await h.service.update({ id: issue.id, description: 'More detail' }, HUMAN)
    await h.service.update({ id: issue.id, labels: ['flaky'] }, HUMAN)

    expect(h.allRuns()).toHaveLength(1)
  })

  it('runs automatically once per workflow and issue, even after the run ended', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.engine.dismiss({ runId: h.onlyRun().id }, HUMAN)

    await h.raise(issue.id, 'medium')
    await h.raise(issue.id, 'urgent')

    expect(h.allRuns()).toHaveLength(1)
    expect(h.onlyRun().state).toBe('dismissed')
  })

  it('gives the first claiming workflow the issue and lets also-runs workflows run alongside', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())
    h.saveWorkflow(triageBot())
    h.saveWorkflow(
      notifyOnly({
        id: 'notify-urgent',
        name: 'Notify on urgent',
        claimsIssue: false,
        trigger: {
          type: 'issue',
          match: { kind: ['bug'], priority: ['urgent'] },
          acceptAutomationFiled: false
        }
      })
    )

    await h.fileIssue('Lock leak', { priority: 'urgent' })

    const runs = h.allRuns()
    expect(runs.map((run) => [run.workflowName, run.claiming]).sort()).toEqual([
      ['Hot bugs', true],
      ['Notify on urgent', false]
    ])
    expect(h.events().map((event) => event.summary)).toContain('Skipped: claimed by Hot bugs')
  })

  it('skips a later claiming match while a run is in flight, and still fires on a later transition', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())
    h.saveWorkflow({
      ...triageBot(),
      trigger: {
        type: 'issue',
        match: { kind: ['bug'], labelsAny: ['triage-bot'] },
        acceptAutomationFiled: false
      }
    })
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    const hot = h.onlyRun()

    await h.service.update({ id: issue.id, labels: ['triage-bot'] }, HUMAN)

    expect(h.allRuns()).toHaveLength(1)
    expect(h.events().map((event) => event.summary)).toContain(
      'Skipped: already being worked by Hot bugs'
    )

    await h.engine.dismiss({ runId: hot.id }, HUMAN)
    await h.service.update({ id: issue.id, labels: [] }, HUMAN)
    await h.service.update({ id: issue.id, labels: ['triage-bot'] }, HUMAN)

    expect(h.allRuns().map((run) => run.workflowName)).toEqual([
      'All bugs to triage bot',
      'Hot bugs'
    ])
  })

  it('skips a claiming match while someone has reserved the issue, or is working it', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())
    const reserved = await h.fileIssue('Reserved', { priority: 'medium' })
    h.store.write(h.now(), (scope) =>
      reserveIssueStart(scope, requireIssue(scope.db, reserved.uid), HUMAN)
    )
    await h.raise(reserved.id, 'urgent')

    const worked = await h.fileIssue('Worked', { priority: 'medium', status: 'todo' })
    await h.service.claim({ target: { workspace: 'repo-quirky::/work/quirky' } }, agentActor())
    await h.raise(worked.id, 'urgent')

    expect(h.allRuns()).toEqual([])
    expect(
      h
        .events()
        .filter((event) => event.summary === 'Skipped: already being worked by your session')
    ).toHaveLength(2)
  })

  it('sends new matches to the workflow that was reordered first, and leaves existing runs alone', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())
    h.saveWorkflow(triageBot())
    const first = await h.fileIssue('First', { priority: 'urgent' })

    h.engine.revisions.reorder({ projectKey: QUIRKY_KEY, slugs: ['triage-bot', 'hot-bugs'] }, HUMAN)
    const second = await h.fileIssue('Second', { priority: 'urgent' })

    const byIssue = Object.fromEntries(h.allRuns().map((run) => [run.issueId, run.workflowName]))
    expect(byIssue).toEqual({
      [first.id]: 'Hot bugs',
      [second.id]: 'All bugs to triage bot'
    })
  })

  it('does not apply workflows to issues a run filed, unless the workflow opts in', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs({
        id: 'filer',
        name: 'Filer',
        start: 'file',
        steps: {
          file: {
            type: 'issue_action',
            file: { kind: 'test_gap', title: 'Regression test for {{issue.id}}' },
            next: 'end'
          }
        }
      })
    )
    const testGaps = notifyOnly({
      id: 'test-gaps',
      name: 'Test gaps',
      trigger: { type: 'issue', match: { kind: ['test_gap'] }, acceptAutomationFiled: false }
    })
    h.saveWorkflow(testGaps)

    await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()

    const filed = (
      await h.service.list({ target: { workspace: 'repo-quirky::/work/quirky' } })
    ).issues.find((issue) => issue.kind === 'test_gap')
    expect(filed?.title).toBe('Regression test for QRK-1')
    expect(h.allRuns().map((run) => run.workflowName)).toEqual(['Filer'])
    expect(h.events().map((event) => event.summary)).toContain(
      "Filed by automation, so workflows don't apply"
    )
    expect(h.logs).toEqual([])
  })

  it('lets an opted-in workflow take an automation-filed issue at depth 1 and holds deep chains', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs({
        id: 'filer',
        name: 'Filer',
        start: 'file',
        steps: {
          file: {
            type: 'issue_action',
            file: { kind: 'test_gap', title: 'Regression test for {{issue.id}}' },
            next: 'end'
          }
        }
      })
    )
    h.saveWorkflow(
      notifyOnly({
        id: 'test-gaps',
        name: 'Test gaps',
        trigger: { type: 'issue', match: { kind: ['test_gap'] }, acceptAutomationFiled: true }
      })
    )

    await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()

    const gapRun = h.allRuns().find((run) => run.workflowName === 'Test gaps')
    expect(gapRun).toBeDefined()
    const depth = h.store
      .connection()
      .prepare('SELECT automation_depth FROM issues WHERE kind = ?')
      .get('test_gap')
    expect(Number(depth?.automation_depth)).toBe(1)

    h.service.writeForWorkflow(
      {
        kind: 'workflow',
        runId: 'wfr_x',
        stepId: 's',
        lineage: { runId: 'wfr_x', stepId: 's', depth: 4 }
      },
      (scope) =>
        createIssue(
          scope,
          QUIRKY_KEY,
          { displayName: 'quirky', sourceRepoIds: ['repo-quirky'] },
          {
            target: { project: QUIRKY_KEY },
            kind: 'test_gap',
            title: 'Four hops deep',
            notDuplicate: true
          },
          UNKNOWN_AGENT
        )
    )
    const deep = h.allRuns().find((run) => run.holds.length > 0)
    expect(deep?.state).toBe('held')
    expect(deep?.holds[0].reason).toBe('chain-depth')
    expect(deep?.holds[0].detail).toBe('Chain depth 4 is over the limit of 3')
  })

  it('never matches on the engine own changes to an existing issue', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs({
        id: 'tagger',
        name: 'Tagger',
        start: 'tag',
        steps: {
          tag: { type: 'issue_action', set: { addLabels: ['auto-fixed'] }, next: 'end' }
        }
      })
    )
    h.saveWorkflow(
      notifyOnly({
        id: 'on-auto-fixed',
        name: 'On auto fixed',
        claimsIssue: false,
        trigger: {
          type: 'issue',
          match: { labelsAny: ['auto-fixed'] },
          acceptAutomationFiled: false
        }
      })
    )

    await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()
    expect(h.allRuns().map((run) => run.workflowName)).toEqual(['Tagger'])

    const control = await h.fileIssue('By hand', { priority: 'medium' })
    await h.service.update({ id: control.id, labels: ['auto-fixed'] }, HUMAN)
    await h.settle()
    expect(
      h
        .allRuns()
        .map((run) => run.workflowName)
        .sort()
    ).toEqual(['On auto fixed', 'Tagger'])
    expect(h.logs).toEqual([])
  })

  it('keeps the issue write when detection throws, then replays the changes in order', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())
    h.breakDetection()

    const issue = await h.fileIssue('Lock leak', { priority: 'medium' })
    await h.raise(issue.id, 'urgent')

    expect((await h.service.get({ id: issue.id })).issue.priority).toBe('urgent')
    expect(h.allRuns()).toEqual([])
    const logged = h.store
      .connection()
      .prepare('SELECT COUNT(*) AS total FROM workflow_change_log')
      .get()
    expect(Number(logged?.total)).toBe(2)

    h.restoreDetection()
    await h.engine.tick()

    expect(h.allRuns()).toHaveLength(1)
    const left = h.store
      .connection()
      .prepare('SELECT COUNT(*) AS total FROM workflow_change_log')
      .get()
    expect(Number(left?.total)).toBe(0)
  })

  it('replays against the revisions that were live at the change, not today', async () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs())
    h.saveWorkflow({
      ...triageBot(),
      trigger: {
        type: 'issue',
        match: { kind: ['bug'], priority: ['urgent'] },
        acceptAutomationFiled: false
      }
    })
    h.breakDetection()
    const issue = await h.fileIssue('Lock leak', { priority: 'medium' })
    await h.raise(issue.id, 'urgent')

    h.engine.revisions.saveWorkflow(
      {
        projectKey: QUIRKY_KEY,
        slug: 'hot-bugs',
        yaml: serializeWorkflow(
          hotBugs({
            trigger: {
              type: 'issue',
              match: { kind: ['bug'], priority: ['low'] },
              acceptAutomationFiled: false
            }
          })
        ),
        source: 'editor',
        byUser: true
      },
      HUMAN
    )
    h.engine.revisions.setEnabled({ workflowUid: uid, enabled: false, byUser: true }, HUMAN)
    h.engine.revisions.reorder({ projectKey: QUIRKY_KEY, slugs: ['triage-bot', 'hot-bugs'] }, HUMAN)
    h.restoreDetection()

    await h.engine.tick()

    const run = h.onlyRun()
    expect(run).toMatchObject({ workflowName: 'Hot bugs', workflowRev: 1 })
  })
})
