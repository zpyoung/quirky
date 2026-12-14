import { describe, expect, it } from 'vitest'
import type { WorkflowDefinition } from './workflow-types'
import { serializeWorkflow } from './workflow-yaml'
import { HUMAN, QUIRKY_KEY, agentActor } from '../issues-fixtures'
import {
  CallerNotAllowedError,
  humanReviewerFrom,
  type HumanReviewer
} from './workflow-human-reviewer'
import { sha256 } from './workflow-engine-context'
import { hotBugs, workflowHarness, type WorkflowHarness } from './workflow-engine-fixtures'

const AGENT = agentActor()
const desktop = (): HumanReviewer => humanReviewerFrom({ caller: { kind: 'desktop' } })

function save(
  h: WorkflowHarness,
  definition: WorkflowDefinition,
  options: { byUser: boolean; slug?: string | null; ifRevision?: number } = { byUser: true }
) {
  return h.engine.revisions.saveWorkflow(
    {
      projectKey: QUIRKY_KEY,
      slug: options.slug === undefined ? definition.id : options.slug,
      yaml: serializeWorkflow(definition),
      source: options.byUser ? 'editor' : 'cli',
      byUser: options.byUser,
      ...(options.ifRevision === undefined ? {} : { ifRevision: options.ifRevision })
    },
    options.byUser ? HUMAN : AGENT
  )
}

function thrownBy(work: () => unknown): unknown {
  try {
    work()
  } catch (error) {
    return error
  }
  throw new Error('expected the call to throw')
}

function revisionStatuses(h: WorkflowHarness, uid: string): string[] {
  return h.store
    .connection()
    .prepare('SELECT status FROM workflow_revisions WHERE workflow_uid = ? ORDER BY rev')
    .all(uid)
    .map((row) => String(row.status))
}

function listed(h: WorkflowHarness): string[] {
  return h.store
    .connection()
    .prepare(
      'SELECT slug FROM workflows WHERE project_key = ? AND archived_at IS NULL ORDER BY position'
    )
    .all(QUIRKY_KEY)
    .map((row) => String(row.slug))
}

function named(id: string): WorkflowDefinition {
  return hotBugs({
    id,
    name: id.toUpperCase(),
    start: 'tell',
    steps: { tell: { type: 'notify', to: ['desktop'], next: 'end' } }
  })
}

describe('the review rule', () => {
  it('applies a person save at once, even to an enabled workflow', () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(hotBugs())

    const result = save(h, hotBugs({ maxActive: 5 }))

    expect(result.status).toBe('saved')
    expect(result.workflow).toMatchObject({ liveRev: 2, maxActive: 5, proposedRev: null })
  })

  it('applies an agent create and a save to a disabled workflow at once', () => {
    const h = workflowHarness({ bind: false })

    const created = save(h, hotBugs({ id: 'agent-made', name: 'Agent made' }), {
      byUser: false,
      slug: null
    })
    expect(created.status).toBe('saved')
    expect(created.workflow).toMatchObject({ slug: 'agent-made', enabled: false, liveRev: 1 })

    const edited = save(h, hotBugs({ id: 'agent-made', name: 'Agent made', maxActive: 3 }), {
      byUser: false
    })
    expect(edited.status).toBe('saved')
    expect(edited.workflow.liveRev).toBe(2)
  })

  it('proposes an agent change to an enabled workflow, which keeps running its live revision', () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs())

    const result = save(h, hotBugs({ maxActive: 5 }), { byUser: false, ifRevision: 1 })

    expect(result).toMatchObject({ status: 'proposed', proposedRev: 2 })
    expect(result.workflow).toMatchObject({ liveRev: 1, maxActive: 1, proposedRev: 2 })
    expect(revisionStatuses(h, uid)).toEqual(['live', 'proposed'])
    const proposal = result.workflow.proposed
    expect(proposal).toMatchObject({ rev: 2, proposesEnable: false, author: AGENT })
    expect(h.attention.requests.at(-1)).toMatchObject({
      subject: { kind: 'revision', workflowUid: uid, rev: 2, contentHash: proposal?.contentHash },
      title: 'Rev 2 of Hot bugs'
    })
    expect(proposal?.contentHash).toBe(sha256(serializeWorkflow(hotBugs({ maxActive: 5 }))))
  })

  it('proposes turning a workflow on when an agent asks, and applies turning it off and reordering at once', () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs(), { enable: false })
    h.saveWorkflow(named('second'), { enable: false })

    const proposed = h.engine.revisions.setEnabled(
      { workflowUid: uid, enabled: true, byUser: false },
      AGENT
    )
    expect(proposed).toMatchObject({ status: 'proposed', proposedRev: 2 })
    expect(proposed.workflow.proposed?.proposesEnable).toBe(true)
    expect(proposed.workflow.enabled).toBe(false)

    h.engine.revisions.reorder({ projectKey: QUIRKY_KEY, slugs: ['second', 'hot-bugs'] }, AGENT)
    expect(listed(h)).toEqual(['second', 'hot-bugs'])

    const accepted = h.engine.revisions.reviewRevision(
      {
        workflowUid: uid,
        rev: 2,
        contentHash: proposed.workflow.proposed?.contentHash ?? '',
        decision: 'accept'
      },
      desktop()
    )
    expect(accepted).toMatchObject({ enabled: true, liveRev: 2, proposed: null })
    const armed = h.store
      .connection()
      .prepare('SELECT armed_at FROM workflows WHERE uid = ?')
      .get(uid)
    expect(Number(armed?.armed_at)).toBe(h.now())

    const off = h.engine.revisions.setEnabled(
      { workflowUid: uid, enabled: false, byUser: false },
      AGENT
    )
    expect(off.workflow.enabled).toBe(false)
  })

  it('keeps one proposal at a time and rejects the older one as replaced', () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs())

    save(h, hotBugs({ maxActive: 2 }), { byUser: false })
    const second = save(h, hotBugs({ maxActive: 3 }), { byUser: false })

    expect(second).toMatchObject({ status: 'proposed', proposedRev: 3 })
    expect(revisionStatuses(h, uid)).toEqual(['live', 'rejected', 'proposed'])
    expect(h.attention.resolved).toContainEqual({
      subject: expect.objectContaining({ kind: 'revision', rev: 2 }),
      outcome: 'superseded'
    })
  })

  it('accepts or rejects only the text the reviewer was shown', () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs())
    const proposal = save(h, hotBugs({ maxActive: 5 }), { byUser: false }).workflow.proposed
    const hash = proposal?.contentHash ?? ''

    expect(
      thrownBy(() =>
        h.engine.revisions.reviewRevision(
          { workflowUid: uid, rev: 2, contentHash: 'something-else', decision: 'accept' },
          desktop()
        )
      )
    ).toMatchObject({ code: 'conflict', details: { reason: 'proposal_changed' } })

    const rejected = h.engine.revisions.reviewRevision(
      { workflowUid: uid, rev: 2, contentHash: hash, decision: 'reject' },
      desktop()
    )
    expect(rejected).toMatchObject({ liveRev: 1, maxActive: 1, proposed: null })
    expect(revisionStatuses(h, uid)).toEqual(['live', 'rejected'])
    expect(
      thrownBy(() =>
        h.engine.revisions.reviewRevision(
          { workflowUid: uid, rev: 2, contentHash: hash, decision: 'accept' },
          desktop()
        )
      )
    ).toMatchObject({ details: { reason: 'proposal_changed' } })
    expect(h.events().map((event) => event.summary)).toContain(
      'Rev 2 of Hot bugs proposed by claude, rejected by you'
    )
  })

  it('names who proposed and who accepted in the workflow history', () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs())
    const proposal = save(h, hotBugs({ maxActive: 5 }), { byUser: false }).workflow.proposed

    h.engine.revisions.reviewRevision(
      { workflowUid: uid, rev: 2, contentHash: proposal?.contentHash ?? '', decision: 'accept' },
      desktop()
    )

    expect(h.events().map((event) => event.summary)).toContain(
      'Rev 2 of Hot bugs proposed by claude, accepted by you'
    )
  })

  it('keeps rejected text out of subsequent edits and enable requests', () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs())
    const proposal = save(h, hotBugs({ maxActive: 5 }), { byUser: false }).workflow.proposed
    h.engine.revisions.reviewRevision(
      { workflowUid: uid, rev: 2, contentHash: proposal?.contentHash ?? '', decision: 'reject' },
      desktop()
    )
    const edit = (ifRevision: number) =>
      save(h, hotBugs({ maxActive: 3 }), { byUser: false, ifRevision })
    expect(thrownBy(() => edit(2))).toMatchObject({ details: { reason: 'stale_revision' } })
    expect(edit(1)).toMatchObject({ status: 'proposed', proposedRev: 3 })
    const next = h.engine.revisions.detail(uid).proposed
    h.engine.revisions.reviewRevision(
      { workflowUid: uid, rev: 3, contentHash: next?.contentHash ?? '', decision: 'reject' },
      desktop()
    )
    h.engine.revisions.setEnabled({ workflowUid: uid, enabled: false, byUser: true }, HUMAN)
    const result = h.engine.revisions.setEnabled(
      { workflowUid: uid, enabled: true, byUser: false },
      AGENT
    )
    expect(result.workflow.proposed).toMatchObject({
      rev: 4,
      yaml: result.workflow.yaml,
      proposesEnable: true
    })
    expect(revisionStatuses(h, uid)).toEqual(['live', 'rejected', 'rejected', 'proposed'])
  })

  it('refuses a stale ifRevision and a file with problems, writing nothing', () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs())

    expect(
      thrownBy(() => save(h, hotBugs({ maxActive: 5 }), { byUser: true, ifRevision: 7 }))
    ).toMatchObject({ code: 'conflict', details: { reason: 'stale_revision' } })
    const dangling = hotBugs({
      steps: {
        fix: { type: 'action', action: 'worktree_run', pipeline: 'bug-fix', done: 'missing' }
      }
    })
    expect(thrownBy(() => save(h, dangling))).toMatchObject({
      code: 'invalid_argument',
      details: {
        problems: expect.arrayContaining([expect.objectContaining({ code: 'unknown_step' })])
      }
    })
    expect(revisionStatuses(h, uid)).toEqual(['live'])
  })
})

describe('who may review', () => {
  it('builds a reviewer only from a transport that proves a person', () => {
    expect(humanReviewerFrom({ caller: { kind: 'desktop' } })).toMatchObject({
      human: true,
      surface: 'desktop'
    })
    expect(
      humanReviewerFrom({
        caller: { kind: 'paired-device', deviceId: 'phone' },
        clientKind: 'mobile'
      })
    ).toMatchObject({ surface: 'phone' })
    for (const context of [
      { caller: { kind: 'local-cli' } },
      { caller: { kind: 'paired-device', deviceId: 'laptop' }, clientKind: 'runtime' },
      { caller: { kind: 'avatar', sessionId: 's' } },
      {}
    ] as const) {
      expect(() => humanReviewerFrom(context)).toThrow(CallerNotAllowedError)
    }
  })

  it('refuses a reviewer that was not issued by humanReviewerFrom', () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs())
    const proposal = save(h, hotBugs({ maxActive: 5 }), { byUser: false }).workflow.proposed

    expect(() =>
      h.engine.revisions.reviewRevision(
        { workflowUid: uid, rev: 2, contentHash: proposal?.contentHash ?? '', decision: 'accept' },
        { human: true, actor: HUMAN, surface: 'desktop' }
      )
    ).toThrow(CallerNotAllowedError)
    expect(revisionStatuses(h, uid)).toEqual(['live', 'proposed'])
  })
})

describe('archiving and restoring', () => {
  it('stops matching an archived workflow and lets the run in flight finish on its revision', async () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs())
    const first = await h.fileIssue('First', { priority: 'urgent' })
    await h.settle()
    const run = h.runOf(first.id)

    const archived = h.engine.revisions.setArchived(
      { workflowUid: uid, archived: true, byUser: false },
      AGENT
    )
    expect(archived.workflow).toMatchObject({ enabled: false })
    expect(archived.workflow.archivedAt).not.toBeNull()
    await h.fileIssue('Second', { priority: 'urgent' })
    await h.settle()
    expect(h.allRuns()).toHaveLength(1)

    await h.approve(run.id)
    expect(h.detail(run.id)).toMatchObject({ state: 'active', workflowRev: 1 })
  })

  it('lists a proposal rejected by archiving above the live revision', () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs())
    save(h, hotBugs({ maxActive: 2 }), { byUser: false })

    const archived = h.engine.revisions.setArchived(
      { workflowUid: uid, archived: true, byUser: false },
      AGENT
    )

    expect(archived.workflow.liveRev).toBe(1)
    expect(archived.workflow.revisions).toEqual([
      { rev: 1, status: 'live' },
      { rev: 2, status: 'rejected' }
    ])
  })

  it('restores a workflow disabled, after the neighbour it was listed under, even after a reorder', () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(named('a'), { enable: false })
    const b = h.saveWorkflow(named('b'), { enable: false })
    h.saveWorkflow(named('c'), { enable: false })

    h.engine.revisions.setArchived({ workflowUid: b, archived: true, byUser: true }, HUMAN)
    expect(listed(h)).toEqual(['a', 'c'])
    h.engine.revisions.reorder({ projectKey: QUIRKY_KEY, slugs: ['c', 'a'] }, HUMAN)
    const restored = h.engine.revisions.setArchived(
      { workflowUid: b, archived: false, byUser: false },
      AGENT
    )

    expect(listed(h)).toEqual(['c', 'a', 'b'])
    expect(restored.workflow).toMatchObject({ enabled: false, archivedAt: null })
  })

  it('follows an archived neighbour up to the top when it restores', () => {
    const h = workflowHarness({ bind: false })
    const a = h.saveWorkflow(named('a'), { enable: false })
    const b = h.saveWorkflow(named('b'), { enable: false })
    h.saveWorkflow(named('c'), { enable: false })

    h.engine.revisions.setArchived({ workflowUid: b, archived: true, byUser: true }, HUMAN)
    h.engine.revisions.setArchived({ workflowUid: a, archived: true, byUser: true }, HUMAN)
    expect(listed(h)).toEqual(['c'])

    h.engine.revisions.setArchived({ workflowUid: b, archived: false, byUser: true }, HUMAN)
    expect(listed(h)).toEqual(['b', 'c'])
    h.engine.revisions.setArchived({ workflowUid: a, archived: false, byUser: true }, HUMAN)
    expect(listed(h)).toEqual(['a', 'b', 'c'])
  })

  it('rejects an open proposal when it archives a workflow', () => {
    const h = workflowHarness({ bind: false })
    const uid = h.saveWorkflow(hotBugs())
    save(h, hotBugs({ maxActive: 5 }), { byUser: false })

    h.engine.revisions.setArchived({ workflowUid: uid, archived: true, byUser: true }, HUMAN)

    expect(revisionStatuses(h, uid)).toEqual(['live', 'rejected'])
  })
})
