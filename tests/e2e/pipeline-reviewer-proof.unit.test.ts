import { describe, expect, it } from 'vitest'
import {
  cleanState,
  head,
  project,
  setupGateRun,
  type WorkspaceState
} from './pipeline-gate-fixtures'

async function reviewRun(members?: [string, 'git' | 'folder'][]) {
  const git = { read: async (): Promise<WorkspaceState> => cleanState() }
  const fixture = setupGateRun({ readWorkspaceState: () => git.read() }, members)
  const runId = await fixture.apply('feature', 'review')
  const verdict = () =>
    fixture.engine.recordReviewerVerdict(project, {
      runId,
      stageId: 'review',
      bySessionId: 'tool:trusted-local:runtime',
      status: 'pass',
      summary: 'Looks right.'
    })
  const advance = () => fixture.engine.advanceStage(project, { runId, stageId: 'review' })
  const lastResult = () => fixture.read(runId).stages.review!.gateResults.at(-1)
  return { ...fixture, git, runId, verdict, advance, lastResult }
}

describe('reviewer gate proof', () => {
  it.each([
    ['unknown current commit', cleanState(null), 'current_head_unknown'],
    ['missing workspace', { state: 'unavailable', reason: 'not_found' }, 'not_found'],
    ['offline peer', { state: 'unavailable', reason: 'peer_offline' }, 'peer_offline'],
    ['older peer', { state: 'unavailable', reason: 'peer_unsupported' }, 'peer_unsupported'],
    [
      'Git member read as a folder',
      { state: 'folder', activeSessions: 0 },
      'workspace_kind_mismatch'
    ],
    // an older or faulty host can omit the flag its schema requires.
    ['unknown dirty state', Object.assign(cleanState(), { dirty: undefined }), 'dirty_unknown']
  ] satisfies [string, WorkspaceState, string][])(
    'records %s as unavailable and asks the owner',
    async (_name, state, reason) => {
      const f = await reviewRun()
      await f.verdict()
      f.git.read = async () => state
      expect((await f.advance()).outcome).toBe('needs-approval')
      expect(f.lastResult()).toMatchObject({ outcome: 'unavailable', reason })
      f.db.close()
    }
  )

  it('records a peer timeout as unavailable, then passes once the peer answers again', async () => {
    const f = await reviewRun()
    await f.verdict()
    f.git.read = async () => {
      throw new Error('timed out')
    }
    expect((await f.advance()).outcome).toBe('needs-approval')
    expect(f.lastResult()?.outcome).toBe('unavailable')

    await f.answer(f.runId, 'review', 'send-back')
    f.git.read = async () => cleanState()
    expect((await f.advance()).outcome).toBe('passed')
    expect(f.lastResult()).toMatchObject({
      outcome: 'verified',
      reason: 'reviewer_independence_unavailable'
    })
    f.db.close()
  })

  it('never lets a verdict recorded on a dirty tree certify the commit under it', async () => {
    const f = await reviewRun()
    f.git.read = async () => ({ ...cleanState(), dirty: true, dirtyPaths: ['a.ts'] })
    expect(await f.verdict()).toMatchObject({
      unpinned: [{ memberKey: 'service', reason: 'dirty' }]
    })
    // the edits are discarded, so HEAD still names what the reviewer never saw alone.
    f.git.read = async () => cleanState(head)
    expect((await f.advance()).outcome).toBe('failed')
    expect(f.lastResult()?.reason).toBe('reviewed_on_dirty_tree')

    await f.verdict()
    expect((await f.advance()).outcome).toBe('passed')
    f.db.close()
  })

  it('asks for the verdict again when Git was unreadable while it was recorded', async () => {
    const f = await reviewRun()
    f.git.read = async () => ({ state: 'unavailable', reason: 'git_unreadable' })
    expect(await f.verdict()).toMatchObject({
      unpinned: [{ memberKey: 'service', reason: 'unreadable' }]
    })
    f.git.read = async () => cleanState()
    expect((await f.advance()).outcome).toBe('needs-approval')
    expect(f.lastResult()).toMatchObject({
      outcome: 'unavailable',
      reason: 'reviewed_commit_unknown'
    })
    f.db.close()
  })

  it('never stores a folder or relayed review as verified', async () => {
    const f = await reviewRun([
      ['service', 'git'],
      ['notes', 'folder']
    ])
    await f.engine.recordVerdict(project, {
      runId: f.runId,
      stageId: 'review',
      memberKey: 'service',
      bySessionId: 'reviewer',
      status: 'pass',
      reviewedHeadOid: head,
      relayed: true
    })
    await f.engine.recordVerdict(project, {
      runId: f.runId,
      stageId: 'review',
      memberKey: 'notes',
      bySessionId: 'reviewer',
      status: 'pass',
      reviewedHeadOid: null
    })
    expect((await f.advance()).outcome).toBe('needs-approval')
    expect(
      f.read(f.runId).stages.review!.gateResults.map((r) => [r.memberKey, r.outcome, r.reason])
    ).toEqual([
      ['service', 'unavailable', 'reviewer_pass_relayed'],
      ['notes', 'unavailable', 'folder_unverifiable']
    ])
    await f.answer(f.runId, 'review', 'approve')
    expect(f.read(f.runId).stages.review!.passedBy).toBe('approved')
    f.db.close()
  })

  it("fails a launched author's own verdict", async () => {
    const f = await reviewRun()
    const run = f.read(f.runId)
    run.authorSessionIds.push('sess_author')
    run.revision += 1
    f.runs.commitRun(run, run.revision - 1)
    await f.engine.recordVerdict(project, {
      runId: f.runId,
      stageId: 'review',
      memberKey: 'service',
      bySessionId: 'sess_author',
      status: 'pass',
      reviewedHeadOid: head
    })
    expect((await f.advance()).outcome).toBe('failed')
    expect(f.lastResult()?.reason).toBe('verdict_from_author')
    f.db.close()
  })
})
