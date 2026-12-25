import { describe, expect, it } from 'vitest'
import type { Context } from '@quirky/plugin-sdk'
import type { ReviewIdentity } from './workflow-launch-ports'
import { HUMAN, QUIRKY_KEY } from '../issues-fixtures'
import {
  MINUTE,
  agentOnBranch,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflow-engine-fixtures'
import { workflowRepository } from './workflow-repository'

const BRANCH = 'zpyoung/composer-ime'
const REVIEW: ReviewIdentity = { provider: 'github', repo: 'zpyoung/quirky', number: 951 }
const OTHER_REVIEW: ReviewIdentity = { provider: 'github', repo: 'zpyoung/quirky', number: 1020 }
const open = (identity = REVIEW) => ({ state: 'open', identity, headSha: 'c0ffee' }) as const
const merged = (identity = REVIEW) => ({ state: 'merged', identity, headSha: 'c0ffee' }) as const
const closed = (identity = REVIEW) => ({ state: 'closed', identity, headSha: 'c0ffee' }) as const

async function heldRun(h: WorkflowHarness, branch = BRANCH) {
  const issue = await h.fileIssue('Filed from a branch', {
    priority: 'urgent',
    actor: agentOnBranch(branch)
  })
  await h.settle()
  return h.runOf(issue.id)
}

function guard(h: WorkflowHarness, runId: string) {
  const row = h.store
    .connection()
    .prepare('SELECT * FROM workflow_branch_guards WHERE run_id = ?')
    .get(runId)
  return {
    status: row?.status,
    reason: row?.status_reason,
    reviewNumber: row?.review_number,
    headCommit: row?.head_commit,
    baseRef: row?.base_ref
  }
}

const FILED_COMMIT = 'a'.repeat(40)

/** Binds ports with the null base Workstreams reports, so only the host's repository answers count. */
function bindHost(h: WorkflowHarness, inspect: Context['repositoryReviews']['inspect']): void {
  h.engine.bindPorts({
    ...h.ports,
    planning: { ...h.ports.planning, baseRefFor: async () => null },
    review: workflowRepository({ inspect }, QUIRKY_KEY, ['repo-quirky'], async () => {})
  })
}

function savePlainWorkflow(h: WorkflowHarness): void {
  h.saveWorkflow(
    hotBugs({
      start: 'tell',
      steps: { tell: { type: 'notify', to: ['desktop'], next: 'end' } }
    })
  )
}

async function later(h: WorkflowHarness): Promise<void> {
  h.advance(6 * MINUTE)
  await h.engine.tick()
}

describe('the branch guard', () => {
  it('holds a run filed from an unmerged branch, and releases it when the PR is squash merged', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = open()
    const run = await heldRun(h)

    expect(run).toMatchObject({ state: 'held', guard: { branch: BRANCH, status: 'open' } })
    expect(h.detail(run.id).holds).toEqual([
      { reason: 'branch', detail: `Waiting for branch ${BRANCH} to merge` }
    ])

    h.review.byBranchResult = merged()
    h.review.contained = 'no'
    await later(h)

    expect(h.detail(run.id).state).toBe('pending')
    expect(h.review.byBranchCalls.every((call) => call.headCommit === 'c0ffee')).toBe(true)
    expect(h.review.byBranchCalls.at(-1)?.known).toEqual(REVIEW)
    expect(guard(h, run.id)).toMatchObject({ status: 'merged', reviewNumber: 951, baseRef: 'main' })
  })

  it('coalesces pull request observations of one branch into a single probe', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = open()
    await heldRun(h)
    const before = h.review.byBranchCalls.length

    for (let index = 0; index < 1000; index += 1) {
      h.engine.notePullRequest({
        repoId: 'repo-quirky',
        branch: BRANCH,
        number: 951,
        state: 'open',
        headSha: 'c0ffee'
      })
    }
    await h.settle()

    expect(h.review.byBranchCalls.length - before).toBe(1)
  })

  it('drops pull request observations while the ports are unbound', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = open()
    await heldRun(h)
    h.engine.bindPorts(null)

    for (let index = 0; index < 1000; index += 1) {
      h.engine.notePullRequest({
        repoId: 'repo-quirky',
        branch: BRANCH,
        number: 951,
        state: 'open',
        headSha: 'c0ffee'
      })
    }
    const before = h.review.byBranchCalls.length
    h.engine.bindPorts(h.ports)
    await h.settle()

    expect(h.review.byBranchCalls.length - before).toBe(0)
  })

  it('drops a released run that no longer matches the trigger', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = open()
    const run = await heldRun(h)
    await h.service.update({ id: run.issueId, priority: 'low' }, HUMAN)

    h.review.byBranchResult = merged()
    await later(h)

    expect(h.detail(run.id)).toMatchObject({
      state: 'dropped',
      stateReason: 'the issue no longer matches'
    })
  })

  it('treats an issue filed on the base branch as merged', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())

    const run = await heldRun(h, 'main')

    expect(h.detail(run.id).state).toBe('pending')
    expect(guard(h, run.id)).toMatchObject({ status: 'merged', reason: 'filed on the base branch' })
  })

  it.each(['new', 'already stuck'])(
    'releases a %s run filed on the default branch when the branch is a full ref',
    async (row) => {
      const h = workflowHarness({ bind: false })
      savePlainWorkflow(h)
      const issue = await h.fileIssue('Filed on main', {
        priority: 'urgent',
        actor: agentOnBranch('refs/heads/main', FILED_COMMIT)
      })
      const run = h.runOf(issue.id)
      expect(run.state).toBe('held')
      if (row === 'already stuck') {
        h.store
          .connection()
          .prepare(
            `UPDATE workflow_branch_guards
             SET branch = 'refs/heads/main', status = 'unknown', checked_at = ? WHERE run_id = ?`
          )
          .run(h.now(), run.id)
      }

      bindHost(h, async (query) => {
        switch (query.kind) {
          case 'default-base':
            return { state: 'base', baseRef: 'origin/main' }
          case 'review':
            return { state: 'none' }
          case 'head':
            return { state: 'head', head: FILED_COMMIT }
          case 'contains':
            return { state: 'no' }
        }
      })
      await later(h)

      expect(h.detail(run.id).state).toBe('done')
      expect(guard(h, run.id)).toMatchObject({
        status: 'merged',
        reason: 'filed on the base branch',
        baseRef: 'origin/main'
      })
    }
  )

  it('keeps a run held while an older host cannot name the base', async () => {
    const h = workflowHarness({ bind: false })
    savePlainWorkflow(h)
    bindHost(h, async (query) => {
      switch (query.kind) {
        case 'default-base':
          throw new Error('invalid_request')
        case 'review':
          return { state: 'none' }
        case 'head':
          return { state: 'head', head: FILED_COMMIT }
        case 'contains':
          return { state: 'yes' }
      }
    })
    const issue = await h.fileIssue('Filed on a hotfix branch', {
      priority: 'urgent',
      actor: agentOnBranch('refs/heads/hotfix', FILED_COMMIT)
    })
    await h.settle()

    const run = h.runOf(issue.id)
    expect(run.state).toBe('held')
    expect(guard(h, run.id)).toMatchObject({ status: 'unknown', baseRef: null })
  })

  it('follows a base that changes while the run is held', async () => {
    const h = workflowHarness({ bind: false })
    savePlainWorkflow(h)
    let base = 'refs/remotes/origin/main'
    bindHost(h, async (query) => {
      switch (query.kind) {
        case 'default-base':
          return { state: 'base', baseRef: base }
        case 'review':
          return { state: 'none' }
        case 'head':
          return { state: 'head', head: FILED_COMMIT }
        case 'contains':
          return { state: 'no' }
      }
    })
    const issue = await h.fileIssue('Filed on develop', {
      priority: 'urgent',
      actor: agentOnBranch('refs/heads/develop', FILED_COMMIT)
    })
    await h.settle()
    const run = h.runOf(issue.id)
    expect(guard(h, run.id)).toMatchObject({ status: 'open', baseRef: base })

    base = 'refs/remotes/upstream/develop'
    await later(h)

    expect(h.detail(run.id).state).toBe('done')
    expect(guard(h, run.id)).toMatchObject({
      status: 'merged',
      reason: 'filed on the base branch',
      baseRef: base
    })
  })

  it('marks the guard abandoned when the PR closes or the branch is deleted, and runs against base on request', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = open()
    const closedRun = await heldRun(h)

    h.review.byBranchResult = closed()
    await later(h)
    expect(h.detail(closedRun.id).state).toBe('held')
    expect(guard(h, closedRun.id)).toMatchObject({
      status: 'abandoned',
      reason: 'PR closed without merging'
    })
    expect(h.attention.notifications.map((entry) => entry.title)).toContain(
      'Hot bugs is waiting on an abandoned branch'
    )

    await h.engine.release({ runId: closedRun.id, mode: 'against-base' }, HUMAN)
    await h.settle()
    expect(h.detail(closedRun.id).state).toBe('pending')

    h.review.byBranchResult = { state: 'none' }
    h.review.head = 'missing'
    h.review.contained = 'no'
    const deleted = await h.fileIssue('Branch deleted', {
      priority: 'urgent',
      actor: agentOnBranch('zpyoung/gone')
    })
    await h.settle()
    expect(guard(h, h.runOf(deleted.id).id)).toMatchObject({
      status: 'abandoned',
      reason: 'branch deleted'
    })
    expect(h.detail(h.runOf(deleted.id).id).state).toBe('held')
  })

  it('stays held and retries on the next tick when the remote cannot be reached', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = { state: 'unknown', reason: 'offline' }
    h.review.head = 'unknown'
    h.review.contained = 'unknown'
    const run = await heldRun(h)

    expect(guard(h, run.id)).toMatchObject({
      status: 'unknown',
      reason: "can't check the branch right now"
    })
    expect(h.detail(run.id).state).toBe('held')

    h.review.byBranchResult = merged()
    h.review.head = { head: 'c0ffee' }
    await later(h)
    expect(h.detail(run.id).state).toBe('pending')
  })

  it('does not release on a squash merge it cannot see, until the review or the base says so', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = { state: 'none' }
    h.review.contained = 'no'
    const run = await heldRun(h)
    expect(guard(h, run.id).status).toBe('open')

    h.review.contained = 'yes'
    await later(h)

    expect(h.detail(run.id).state).toBe('pending')
    expect(guard(h, run.id)).toMatchObject({ status: 'merged', reason: 'branch is in the base' })
  })

  it('keeps asking for the review it found, so a reused branch name never releases or abandons it', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = open()
    const run = await heldRun(h)

    h.review.byBranchResult = merged(OTHER_REVIEW)
    await later(h)

    expect(h.review.byBranchCalls.at(-1)?.known).toEqual(REVIEW)
    expect(h.detail(run.id).state).toBe('held')
    expect(guard(h, run.id)).toMatchObject({ status: 'open', reviewNumber: 951 })

    h.review.byBranchResult = closed(OTHER_REVIEW)
    await later(h)
    expect(guard(h, run.id).status).toBe('open')
  })

  it('does not hold issues in a folder project or issues filed by a person', async () => {
    const h = workflowHarness({ approved: ['project:p-quirky', 'folder:f-notes'] })
    const notify = hotBugs({
      start: 'tell',
      steps: { tell: { type: 'notify', to: ['desktop'], next: 'end' } }
    })
    h.saveWorkflow(notify, { projectKey: 'folder:f-notes' })
    h.saveWorkflow({ ...notify, id: 'for-humans', name: 'For humans' })
    const folderIssue = await h.fileIssue('In a folder', {
      priority: 'urgent',
      actor: agentOnBranch(BRANCH),
      target: { workspace: 'folder:f-notes' }
    })
    const humanIssue = await h.fileIssue('Filed by a person', { priority: 'urgent' })
    await h.settle()

    const runs = h.engine.listRuns({ projectKeys: ['folder:f-notes', 'project:p-quirky'] })
    const byIssue = Object.fromEntries(runs.map((run) => [run.issueId, run]))
    expect(byIssue[folderIssue.id]).toMatchObject({ state: 'done', guard: null })
    expect(byIssue[humanIssue.id]).toMatchObject({ state: 'done', guard: null })
  })
})
