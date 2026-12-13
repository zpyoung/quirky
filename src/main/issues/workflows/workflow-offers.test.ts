import { describe, expect, it } from 'vitest'
import { parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import { serializeWorkflow } from '../../../shared/issues/workflows/workflow-yaml'
import type { RpcContext } from '../../runtime/rpc/core'
import { HUMAN, QUIRKY_KEY, agentActor } from '../issues-fixtures'
import {
  WorkflowAnswerRefusedError,
  applyWorkflowAnswer,
  needsHumanReviewer
} from './workflow-attention-answers'
import { holdKeyForSubject } from './workflow-attention'
import {
  bugFixAt,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflow-engine-fixtures'
import { CallerNotAllowedError, humanReviewerFrom } from './workflow-human-reviewer'
import type { AttentionSubject } from './workflow-launch-ports'

type Caller = Pick<RpcContext, 'caller' | 'clientKind'>

const DESKTOP: Caller = { caller: { kind: 'desktop' } }
const RUNTIME_PAIRED: Caller = {
  caller: { kind: 'paired-device', deviceId: 'device-desktop' },
  clientKind: 'runtime'
}

/** What `needsYou.answer` does with a workflow approval: parse the hold key, then carry the answer to the engine. */
async function answerFromNeedsYou(
  h: WorkflowHarness,
  subject: AttentionSubject,
  approve: boolean,
  caller: Caller
): Promise<void> {
  const key = parseHoldKey(holdKeyForSubject('local', subject))
  if (key?.kind !== 'issue-workflow') {
    throw new Error('expected a workflow hold key')
  }
  const reviewer = needsHumanReviewer(key.subject) ? humanReviewerFrom(caller) : null
  await applyWorkflowAnswer(h.engine, key.subject, approve, reviewer)
}

async function pendingRun(h: WorkflowHarness) {
  const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
  await h.settle()
  const run = h.runOf(issue.id)
  if (!run.offer) {
    throw new Error('the run has no open offer')
  }
  return { issue, run, offer: run.offer }
}

describe('approving an offer that was superseded', () => {
  it('is refused on the desktop, the CLI and Needs you, and the replacement needs its own approval', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const { run, offer: old } = await pendingRun(h)

    h.changePipeline(bugFixAt('rev 2'))
    await h.settle()
    const current = h.engine.runSummary(run.id).offer
    expect(current?.id).not.toBe(old.id)

    await expect(h.engine.approve({ offerId: old.id }, HUMAN)).rejects.toMatchObject({
      details: { reason: 'offer_superseded' }
    })
    await expect(h.engine.approve({ offerId: old.id }, agentActor())).rejects.toMatchObject({
      details: { reason: 'offer_superseded' }
    })
    const refused = answerFromNeedsYou(h, { kind: 'offer', offerId: old.id }, true, DESKTOP)
    await expect(refused).rejects.toBeInstanceOf(WorkflowAnswerRefusedError)
    await expect(refused).rejects.toMatchObject({
      reason: 'already_decided',
      detail: 'offer_superseded'
    })
    await h.settle()
    expect(h.detail(run.id).state).toBe('pending')
    expect(h.launchers.worktreeRun.launched).toEqual([])

    await answerFromNeedsYou(h, { kind: 'offer', offerId: current?.id ?? '' }, true, DESKTOP)
    await h.settle()
    expect(h.detail(run.id).state).toBe('active')
    expect(h.launchers.worktreeRun.plans[0].pipelineRev).toBe(2)
  })
})

describe('starting a run by hand from a preview', () => {
  it('starts nothing when the workflow revision, the step or the plan hash is stale', async () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Not urgent', { priority: 'low' })
    const [preview] = await h.engine.previewRuns({ workflowUid: uid, issueUids: [issue.uid] })
    const item = { issueUid: issue.uid, stepId: 'fix', planHash: preview.plan?.hash ?? null }
    const staleCalls = [
      { workflowRev: 99, items: [item] },
      { workflowRev: 1, items: [{ ...item, stepId: 'elsewhere' }] },
      { workflowRev: 1, items: [{ ...item, planHash: 'not-the-hash' }] }
    ]

    for (const call of staleCalls) {
      await expect(h.engine.startRuns({ workflowUid: uid, ...call }, HUMAN)).rejects.toMatchObject({
        code: 'conflict',
        details: { reason: 'preview_stale' }
      })
    }
    await h.settle()
    expect(h.allRuns()).toEqual([])
    expect(h.launchers.worktreeRun.launched).toEqual([])

    const [started] = await h.engine.startRuns(
      { workflowUid: uid, workflowRev: 1, items: [item] },
      HUMAN
    )
    await h.settle()
    expect(h.detail(started.id).state).toBe('active')
  })
})

describe('deciding a proposed revision', () => {
  async function proposal(h: WorkflowHarness) {
    const uid = h.saveWorkflow(hotBugs())
    const saved = h.engine.revisions.saveWorkflow(
      {
        projectKey: QUIRKY_KEY,
        slug: 'hot-bugs',
        yaml: serializeWorkflow(hotBugs({ maxActive: 5 })),
        source: 'cli',
        byUser: false
      },
      agentActor()
    )
    const contentHash = saved.workflow.proposed?.contentHash ?? ''
    return { uid, subject: { kind: 'revision', workflowUid: uid, rev: 2, contentHash } as const }
  }

  it('refuses an accept that names text other than the one shown, and keeps it proposed', async () => {
    const h = workflowHarness({ bind: false })
    const { uid, subject } = await proposal(h)

    await expect(
      answerFromNeedsYou(h, { ...subject, contentHash: 'older-text' }, true, DESKTOP)
    ).rejects.toMatchObject({ reason: 'already_decided', detail: 'proposal_changed' })

    expect(h.engine.revisions.detail(uid)).toMatchObject({ liveRev: 1 })
    expect(h.engine.revisions.detail(uid).proposed).not.toBeNull()
  })

  it('refuses a runtime-paired caller on a revision, while it can still approve a run', async () => {
    const h = workflowHarness()
    const { uid, subject } = await proposal(h)

    const refused = answerFromNeedsYou(h, subject, true, RUNTIME_PAIRED)
    await expect(refused).rejects.toBeInstanceOf(CallerNotAllowedError)
    expect(h.engine.revisions.detail(uid).proposed).not.toBeNull()

    const { run, offer } = await pendingRun(h)
    await answerFromNeedsYou(h, { kind: 'offer', offerId: offer.id }, true, RUNTIME_PAIRED)
    await h.settle()
    expect(h.detail(run.id).state).toBe('active')

    await answerFromNeedsYou(h, subject, true, DESKTOP)
    expect(h.engine.revisions.detail(uid)).toMatchObject({ liveRev: 2, proposed: null })
  })
})
