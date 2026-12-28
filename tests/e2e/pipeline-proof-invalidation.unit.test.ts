import { describe, expect, it, vi } from 'vitest'
import { RunRecoveryGuard } from '../../plugins/pipelines/src/engine/run-recovery-guard'
import { resumeWaitingStages } from '../../plugins/pipelines/src/engine/waiting-stage-resume'
import { saveReplaySettings } from '../../plugins/pipelines/src/replay/replay-settings'
import { cleanState, project, ran } from './pipeline-gate-fixtures'
import { A, B, REMOTE, setup, WORKTREE } from './pipeline-proof-fixtures'

describe.each([
  ['a worktree', WORKTREE],
  ['a remote worktree', REMOTE]
] as const)('proof accepted before an edit, on %s', (_name, members) => {
  it('asks once, keeps the evidence, and never revives the answer when A comes back', async () => {
    const f = setup([...members])
    const runId = await f.fixedOnA()
    const evidence = structuredClone(f.read(runId).stages.fix!.gateResults)
    const snapshots = f.runSnapshot.mock.calls.length
    f.moveTo(B)
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('Fix was accepted at aaaaaaaa, but service is now at bbbbbbbb.')
    expect(f.read(runId).currentStageId).toBe('review')
    expect(f.read(runId).stages.fix!.gateResults).toEqual(evidence)
    expect(f.read(runId).stages.fix!.applicability?.service).toMatchObject({
      applicability: 'stale',
      reasons: ['input_changed']
    })
    expect(f.completion(runId, 'fix')).toEqual({ kind: 'input-changed' })
    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.cards(runId)).toHaveLength(1)

    // the card answers for every later stage while B stays put.
    await f.answer(runId, 'review', 'approve')
    f.moveTo(A)
    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain(
      'Review was accepted at bbbbbbbb, but service is now at aaaaaaaa.'
    )
    expect(f.cards(runId)).toHaveLength(2)
    expect(f.runSnapshot).toHaveBeenCalledTimes(snapshots)
    expect(f.startWorker).not.toHaveBeenCalled()
    f.db.close()
  })

  it('delivers without a second card once the owner approved the change', async () => {
    const f = setup([...members])
    const runId = await f.fixedOnA()
    f.moveTo(B)
    await f.review(runId)
    await f.advance(runId, 'review')
    await f.answer(runId, 'review', 'approve')

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('passed')
    expect(f.read(runId).status).toBe('completed')
    expect(f.cards(runId)).toHaveLength(1)
    f.db.close()
  })

  it('exports the commit a check was accepted on, with run content off', async () => {
    const f = setup([...members])
    const runId = await f.fixedOnA()
    const inputs = f.runs.replay.ledger
      .records(project, runId)
      .flatMap((record) =>
        record.record === 'check' ? [[record.stageId, record.result.input]] : []
      )

    expect(inputs).toEqual([
      ['reproduce', { kind: 'unavailable', reason: 'workspace_not_observed' }],
      ['fix', f.read(runId).stages.fix!.gateResults[0]!.checkResult!.input]
    ])
    expect(inputs[1]![1]).toMatchObject({ kind: 'git-worktree', head: A, changes: 'clean' })
    f.db.close()
  })

  it('completes with no card when nothing changed', async () => {
    const f = setup([...members])
    const runId = await f.fixedOnA()
    await f.review(runId)
    await f.advance(runId, 'review')
    await f.advance(runId, 'draft-pr')

    expect(f.read(runId).status).toBe('completed')
    expect(f.cards(runId)).toEqual([])
    expect(f.completion(runId, 'fix')).toEqual({ kind: 'verified' })
    f.db.close()
  })
})

it('reads a stage that passes on its second attempt as verified', async () => {
  const f = setup()
  const runId = await f.apply('bug-fix', 'reproduce')
  await f.advance(runId, 'reproduce')
  const check = f.runSnapshot.getMockImplementation()!
  f.runSnapshot.mockImplementation(async (request) => ({ ...(await check(request)), exitCode: 1 }))
  expect((await f.advance(runId, 'fix')).outcome).toBe('failed')
  f.runSnapshot.mockImplementation(check)
  expect((await f.advance(runId, 'fix')).outcome).toBe('passed')

  expect(f.read(runId).stages.fix!.applicability?.service).toMatchObject({
    applicability: 'applies',
    reasons: []
  })
  expect(f.completion(runId, 'fix')).toEqual({ kind: 'verified' })
  f.db.close()
})

describe('what a change invalidates', () => {
  it('voids only the workspace that moved while another was still being checked', async () => {
    let edit = () => {}
    const f = setup(
      [
        ['service', 'git'],
        ['web', 'git']
      ],
      {
        runSnapshot: async (request) => {
          if (request.workspaceId === 'worktree:web') {
            edit()
          }
          return ran(0)
        }
      }
    )
    edit = () => f.moveTo(B)
    const runId = await f.apply('feature', 'implement')

    expect((await f.advance(runId, 'implement')).outcome).toBe('check-error')
    expect(
      f.read(runId).stages.implement!.gateResults.map((r) => [r.memberKey, r.outcome, r.reason])
    ).toEqual([
      ['service', 'check-error', 'member_changed'],
      ['web', 'verified', 'check_verified']
    ])
    expect(f.read(runId).currentStageId).toBe('implement')
    f.db.close()
  })

  it.each([false, true])(
    'voids a review of a workspace that turned dirty, with run content kept: %s',
    async (keepContent) => {
      let onRead = (_workspaceId: string) => {}
      const dirty = new Set<string>()
      const f = setup(
        [
          ['service', 'git'],
          ['web', 'git']
        ],
        {
          readWorkspaceState: async ({ workspaceId }) => {
            const state = { ...cleanState(A), dirty: dirty.has(workspaceId) }
            onRead(workspaceId)
            return state
          }
        }
      )
      saveReplaySettings(f.db, project, { keepContent, retentionDays: 30 }, Date.now())
      const runId = await f.apply('feature', 'review')
      await f.review(runId)
      let serviceReads = 0
      // the review gate's own read of service is the second one when run content is kept.
      onRead = (workspaceId) => {
        serviceReads += workspaceId === 'worktree:service' ? 1 : 0
        if (serviceReads === (keepContent ? 2 : 1)) {
          dirty.add('worktree:service')
        }
      }

      expect((await f.advance(runId, 'review')).outcome).toBe('check-error')
      expect(
        f.read(runId).stages.review!.gateResults.map((r) => [r.memberKey, r.outcome, r.reason])
      ).toEqual([
        ['service', 'check-error', 'member_changed'],
        ['web', 'verified', 'reviewer_independence_unavailable']
      ])
      f.db.close()
    }
  )

  it('names only the workspace whose own commit moved', async () => {
    const f = setup([
      ['service', 'git'],
      ['web', 'git']
    ])
    const runId = await f.apply('feature', 'review')
    await f.review(runId)
    await f.advance(runId, 'review')
    f.moveTo(B, 'web')

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('but web is now at bbbbbbbb')
    expect(f.lastBody()).not.toContain('service is now')
    expect(f.read(runId).stages.review!.applicability).toMatchObject({
      service: { applicability: 'applies' },
      web: { applicability: 'stale' }
    })
    // a liaison can't answer for a required stage through an optional one.
    expect(f.asked.mock.calls.at(-1)![1].floor).toBe('required-stage')
    f.db.close()
  })

  it('treats a different locked test as a change to the Fix proof', async () => {
    const f = setup()
    const runId = await f.fixedOnA()
    const run = f.read(runId)
    run.stages.fix!.lockedTest!.contentsSha256 = 'f'.repeat(64)
    f.runs.commitRun(run)
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.read(runId).stages.fix!.applicability?.service?.reasons).toEqual(['test_changed'])
    f.db.close()
  })

  it('does not count a late reviewer pass for the commit before an edit', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'review')
    f.moveTo(B)
    await f.review(runId, 'review', A)

    expect((await f.advance(runId, 'review')).outcome).toBe('failed')
    expect(f.read(runId).stages.review!.gateResults.at(-1)?.reason).toBe(
      'head_changed_since_review'
    )
    f.db.close()
  })

  it('leaves a gate unresolved for a workspace the required check never saw', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'review')
    await f.review(runId)
    await f.advance(runId, 'review')
    const get = f.scope.get.bind(f.scope)
    vi.spyOn(f.scope, 'get').mockImplementation(async (...args) => {
      const fetched = await get(...args)
      return fetched.found
        ? {
            ...fetched,
            snapshot: {
              ...fetched.snapshot,
              members: [
                ...fetched.snapshot.members,
                {
                  ...fetched.snapshot.members[0]!,
                  memberKey: 'web',
                  workspaceId: 'worktree:web',
                  label: 'web'
                }
              ]
            }
          }
        : fetched
    })

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('Review never checked web.')
    f.db.close()
  })

  it('retries, without spending an attempt, while the pull request is behind the workspace', async () => {
    const f = setup(WORKTREE, {
      inspectRepository: async () => ({
        state: 'draft',
        identity: { provider: 'github', repo: 'o/r', number: 1 },
        headSha: B
      })
    })
    const runId = await f.apply('feature', 'draft-pr')

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('check-error')
    expect(f.read(runId).stages['draft-pr']).toMatchObject({ status: 'open', attempts: 0 })
    f.db.close()
  })
})

describe('owner approvals', () => {
  it('does not apply a hand-off approval after an edit, or after A comes back', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    f.moveTo(B)
    await f.answer(runId, 'tech-spec', 'approve')

    expect(f.read(runId).currentStageId).toBe('tech-spec')
    expect(f.cards(runId).map((card) => card.state)).toEqual(['settled', 'pending'])
    expect(f.lastBody()).toContain('You were asked about service at aaaaaaaa')
    f.moveTo(A)
    await f.answer(runId, 'tech-spec', 'approve')
    expect(f.read(runId).currentStageId).toBe('tech-spec')
    expect(f.cards(runId)).toHaveLength(3)
    await f.answer(runId, 'tech-spec', 'approve')
    expect(f.read(runId).currentStageId).toBe('implement')
    expect(f.startWorker).not.toHaveBeenCalled()
    f.db.close()
  })

  it('sends the replacement card again from the tick after its request was lost', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    f.moveTo(B)
    f.asked.mockRejectedValueOnce(new Error('request reply lost'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await f.answer(runId, 'tech-spec', 'approve')
    expect(f.read(runId).stages['tech-spec']!.filing?.decision.inputs).toEqual({ service: B })

    await resumeWaitingStages(
      project,
      { runs: f.runs, engine: f.engine, scope: f.scope, guard: new RunRecoveryGuard() },
      Date.now() + 5_000
    )
    expect(f.cards(runId).map((card) => card.state)).toEqual(['settled', 'pending'])
    log.mockRestore()
    f.db.close()
  })

  it('asks again at delivery when an approved unverifiable review sees a new commit', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'review')
    await f.engine.recordVerdict(project, {
      runId,
      stageId: 'review',
      memberKey: 'service',
      bySessionId: 'peer',
      status: 'pass',
      reviewedHeadOid: A,
      relayed: true
    })
    await f.advance(runId, 'review')
    await f.answer(runId, 'review', 'approve')
    f.moveTo(B)

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    await f.answer(runId, 'draft-pr', 'approve')
    expect(f.read(runId).status).toBe('completed')
    f.db.close()
  })

  it('names changed required proof on an approval-gated last stage', async () => {
    const f = setup()
    const current = f.library.get(project, 'feature')!
    const stage = (id: string) => current.definition!.stages.find((s) => s.id === id)!
    f.library.saveDefinition(project, {
      definition: {
        ...current.definition!,
        stages: [
          { ...stage('implement'), inputs: [], required: true },
          { ...stage('discovery'), outputs: [] }
        ]
      },
      expectedRevision: current.revision,
      actor: 'owner'
    })
    const runId = await f.apply('feature', 'implement')
    await f.advance(runId, 'implement')
    f.moveTo(B)

    expect((await f.advance(runId, 'discovery')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('Implement was accepted at aaaaaaaa')
    f.db.close()
  })
})

describe('inputs that cannot be confirmed', () => {
  it('never asks a folder workspace again, and never calls its proof verified', async () => {
    const f = setup([['notes', 'folder']])
    const runId = await f.apply('feature', 'review')
    await f.review(runId)
    await f.advance(runId, 'review')
    await f.answer(runId, 'review', 'approve')
    await f.advance(runId, 'draft-pr')
    await f.answer(runId, 'draft-pr', 'approve')

    expect(f.read(runId).status).toBe('completed')
    expect(f.cards(runId)).toHaveLength(2)
    expect(f.read(runId).stages.review!.applicability?.notes?.applicability).toBe('unavailable')
    expect(f.completion(runId, 'review')).toEqual({ kind: 'approved' })
    f.db.close()
  })

  it('keeps going when a check passed on uncommitted files that were then committed', async () => {
    const f = setup()
    const runId = await f.apply('bug-fix', 'reproduce')
    await f.advance(runId, 'reproduce')
    f.dirty.add('service')
    await f.advance(runId, 'fix')
    expect(f.completion(runId, 'fix')).toEqual({ kind: 'inputs-unknown' })
    await f.advance(runId, 'simplify')
    f.dirty.clear()
    f.moveTo(B)
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('passed')
    expect(f.cards(runId)).toEqual([])
    f.db.close()
  })

  it('accepts a run saved by the previous release, whose proof records no inputs', async () => {
    const f = setup()
    const runId = await f.fixedOnA()
    const run = f.read(runId)
    for (const result of run.stages.fix!.gateResults) {
      delete result.checkResult
    }
    delete run.stages.fix!.applicability
    f.runs.commitRun(run)
    expect(f.completion(runId, 'fix')).toEqual({ kind: 'inputs-unknown' })
    expect(f.completion(runId, 'reproduce')).toEqual({ kind: 'verified' })
    f.moveTo(B)
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('passed')
    expect(f.cards(runId)).toEqual([])
    expect(f.read(runId).stages.fix!.applicability?.service).toMatchObject({
      applicability: 'unavailable',
      reasons: ['unrecorded_input']
    })
    expect(f.completion(runId, 'fix')).toEqual({ kind: 'inputs-unknown' })
    f.db.close()
  })
})
