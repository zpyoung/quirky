import { describe, expect, it, vi } from 'vitest'
import { RunRecoveryGuard } from '../../plugins/pipelines/src/engine/run-recovery-guard'
import { resumeWaitingStages } from '../../plugins/pipelines/src/engine/waiting-stage-resume'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { syncScopeEvents } from '../../plugins/pipelines/src/worker-scope-events'
import { cleanState, project, ran, queriedHead } from './pipeline-gate-fixtures'
import { A, B, setup, WORKTREE } from './pipeline-proof-fixtures'

const C = 'c'.repeat(40)

const TWO = [
  ['service', 'git'],
  ['web', 'git']
] as const satisfies Parameters<typeof setup>[0]

const pullRequestAt = (headSha: () => string): Partial<GateExecutionPorts> => ({
  inspectRepository: async () => ({
    state: 'draft',
    identity: { provider: 'github', repo: 'o/r', number: 1 },
    headSha: headSha()
  })
})

const noSnapshots: Partial<GateExecutionPorts> = {
  runSnapshot: async (request) =>
    request.operationId.includes('_reproduce_')
      ? ran(1)
      : { status: 'unavailable', reason: 'snapshot_failed' }
}

type Proof = ReturnType<typeof setup>

/** Feature with an unverifiable Review on commit A that the owner approved. */
async function approvedReviewOnA(f: Proof) {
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
  return runId
}

/** A read that fails while `broken.on`, over the fixture's own workspaces. */
function breakableReads() {
  const broken = { on: false, head: A, dirty: false }
  const gates: Partial<GateExecutionPorts> = {
    readWorkspaceState: async () => {
      if (broken.on) {
        throw new Error('host unreachable')
      }
      return {
        ...cleanState(broken.head),
        ...(broken.dirty ? { dirty: true, dirtyPaths: ['x'] } : {})
      }
    }
  }
  return { broken, gates }
}

function addMember(f: Proof, key: string) {
  const get = f.scope.get.bind(f.scope)
  vi.spyOn(f.scope, 'get').mockImplementation(async (...args) => {
    const fetched = await get(...args)
    if (!fetched.found) {
      return fetched
    }
    const first = fetched.snapshot.members[0]!
    const added = { ...first, memberKey: key, workspaceId: `worktree:${key}`, label: key }
    return {
      ...fetched,
      snapshot: { ...fetched.snapshot, members: [...fetched.snapshot.members, added] }
    }
  })
}

describe('an approval given on A, after Pipelines read B', () => {
  it('asks again when B was seen at delivery and the card sent back before A returned', async () => {
    const f = setup()
    const runId = await approvedReviewOnA(f)
    f.moveTo(B)
    await f.advance(runId, 'draft-pr')
    await f.answer(runId, 'draft-pr', 'send-back')
    f.moveTo(A)

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('Review was approved before service changed')
    f.db.close()
  })

  it('asks again when only a check that errored read B', async () => {
    const pr = { head: A }
    const f = setup(
      WORKTREE,
      pullRequestAt(() => pr.head)
    )
    const runId = await approvedReviewOnA(f)
    f.moveTo(B)
    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('check-error')
    f.moveTo(A)

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    f.db.close()
  })

  it('asks again when HEAD left B before the delivery check closed', async () => {
    let restore = () => {}
    const f = setup(WORKTREE, {
      inspectRepository: async (query) => {
        restore()
        return {
          state: 'draft',
          identity: { provider: 'github', repo: 'o/r', number: 1 },
          headSha: queriedHead(query)
        }
      }
    })
    const runId = await approvedReviewOnA(f)
    f.moveTo(B)
    restore = () => f.moveTo(A)

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('check-error')
    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    f.db.close()
  })

  it('asks again when only a discarded check read B', async () => {
    const f = setup()
    const runId = await approvedReviewOnA(f)
    f.moveTo(B)
    const get = f.scope.get.bind(f.scope)
    let calls = 0
    const spy = vi.spyOn(f.scope, 'get').mockImplementation(async (...args) => {
      const fetched = await get(...args)
      return fetched.found && ++calls === 2
        ? { ...fetched, snapshot: { ...fetched.snapshot, membershipRevision: 99 } }
        : fetched
    })
    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('stale-discarded')
    spy.mockRestore()
    f.moveTo(A)

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    f.db.close()
  })

  it('asks again when only a reviewer verdict read B', async () => {
    const f = setup(WORKTREE, noSnapshots)
    const runId = await f.apply('bug-fix', 'reproduce')
    await f.advance(runId, 'reproduce')
    await f.advance(runId, 'fix')
    await f.answer(runId, 'fix', 'approve')
    await f.advance(runId, 'simplify')
    f.moveTo(B)
    await f.review(runId)
    f.moveTo(A)
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('Fix was approved before service changed')
    f.db.close()
  })

  it('still counts a moved commit when the tree is also dirty', async () => {
    const f = setup()
    const runId = await f.fixedOnA()
    f.moveTo(B)
    f.dirty.add('service')
    await f.review(runId)
    f.dirty.clear()
    await f.review(runId)
    f.dirty.add('service')
    const run = f.read(runId)
    run.stages.review!.status = 'open'
    f.runs.commitRun(run)
    await f.advance(runId, 'review')

    expect(f.read(runId).stages.fix!.applicability?.service).toMatchObject({
      applicability: 'stale',
      reasons: ['input_changed']
    })
    f.db.close()
  })
})

describe('replacing an approval', () => {
  it('saves the new question in the same write that drops the approval', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    f.moveTo(B)
    const commit = f.runs.commitRun.bind(f.runs)
    let writes = 0
    const spy = vi.spyOn(f.runs, 'commitRun').mockImplementation((...args) => {
      if (++writes > 1) {
        throw new Error('database is locked')
      }
      return commit(...args)
    })
    f.asked.mockRejectedValueOnce(new Error('exited'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await f.answer(runId, 'tech-spec', 'approve')
    spy.mockRestore()
    log.mockRestore()

    await resumeWaitingStages(
      project,
      { runs: f.runs, engine: f.engine, scope: f.scope, guard: new RunRecoveryGuard() },
      Date.now() + 5_000
    )
    expect(f.cards(runId).map((card) => card.state)).toEqual(['settled', 'pending'])
    expect(f.lastBody()).toContain('your approval was not applied')
    f.db.close()
  })

  it('lets a later gate pass stand once the replaced approval was sent back', async () => {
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
    f.moveTo(B)
    await f.answer(runId, 'review', 'approve')
    await f.answer(runId, 'review', 'send-back')
    await f.review(runId)
    expect((await f.advance(runId, 'review')).outcome).toBe('passed')
    const cards = f.cards(runId).length

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('passed')
    expect(f.cards(runId)).toHaveLength(cards)
    expect(f.completion(runId, 'review')).toEqual({ kind: 'review-unchecked' })
    f.db.close()
  })

  it('leaves the approval alone when only a workspace it was not about moved', async () => {
    const f = setup([...TWO], noSnapshots)
    const runId = await f.apply('bug-fix', 'reproduce')
    await f.advance(runId, 'reproduce')
    await f.advance(runId, 'fix')
    f.moveTo(B, 'web')
    await f.answer(runId, 'fix', 'approve')
    await f.advance(runId, 'simplify')

    expect(f.read(runId).currentStageId).toBe('review')
    expect(f.cards(runId)).toHaveLength(1)
    f.db.close()
  })

  it('does not count committing the work an owner approved while it was uncommitted', async () => {
    const f = setup(WORKTREE, noSnapshots)
    const runId = await f.apply('bug-fix', 'reproduce')
    await f.advance(runId, 'reproduce')
    f.dirty.add('service')
    await f.advance(runId, 'fix')
    await f.answer(runId, 'fix', 'approve')
    await f.advance(runId, 'simplify')
    f.dirty.clear()
    f.moveTo(B)
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('passed')
    expect(f.cards(runId)).toHaveLength(1)
    f.db.close()
  })

  it('applies an approval whose uncommitted work was committed before it was read', async () => {
    const f = setup(WORKTREE, noSnapshots)
    const runId = await f.apply('feature', 'implement')
    f.dirty.add('service')
    await f.advance(runId, 'implement')
    f.dirty.clear()
    f.moveTo(B)
    await f.answer(runId, 'implement', 'approve')

    expect(f.read(runId).currentStageId).toBe('simplify')
    expect(f.cards(runId)).toHaveLength(1)
    f.db.close()
  })

  it('ignores a liaison answering for changed proof on an optional stage', async () => {
    const f = setup()
    const runId = await f.fixedOnA()
    await f.review(runId)
    await f.advance(runId, 'review')
    f.moveTo(B)
    await f.advance(runId, 'draft-pr')
    await f.answer(runId, 'draft-pr', 'approve', 'liaison')

    expect(f.read(runId).status).toBe('running')
    expect(f.cards(runId).map((card) => card.state)).toEqual(['pending'])
    f.db.close()
  })

  it('applies an answer to the run as it is after the workspaces were read', async () => {
    let during = () => {}
    const f = setup(WORKTREE, {
      readWorkspaceState: async () => {
        during()
        return cleanState(A)
      }
    })
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    during = () => {
      during = () => {}
      const run = f.read(runId)
      run.revision += 1
      f.runs.commitRun(run, run.revision - 1)
    }
    await f.answer(runId, 'tech-spec', 'approve')

    expect(f.read(runId).currentStageId).toBe('implement')
    f.db.close()
  })

  it('drops an approval whose run was switched while the workspaces were being read', async () => {
    let during = async () => {}
    const f = setup(WORKTREE, {
      readWorkspaceState: async () => {
        await during()
        return cleanState(A)
      }
    })
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    during = async () => {
      during = async () => {}
      await f.engine.stopRun(project, runId, 'switched')
    }
    await f.answer(runId, 'tech-spec', 'approve')

    expect(f.read(runId).status).toBe('stopped')
    expect(f.cards(runId).map((card) => card.state)).not.toContain('settled')
    f.db.close()
  })
})

describe('approving a card that would finish the run', () => {
  async function deliveryCard(f: Proof) {
    const runId = await f.fixedOnA()
    await f.review(runId)
    await f.advance(runId, 'review')
    return runId
  }

  it('asks again for a change made while the workspace could not be read', async () => {
    const { broken, gates } = breakableReads()
    const f = setup(WORKTREE, gates)
    const runId = await deliveryCard(f)
    broken.on = true
    await f.advance(runId, 'draft-pr')
    broken.on = false
    broken.head = B
    await f.answer(runId, 'draft-pr', 'approve')

    expect(f.read(runId).status).toBe('running')
    expect(f.lastBody()).toContain('Fix was accepted at aaaaaaaa, but service is now at bbbbbbbb.')
    await f.answer(runId, 'draft-pr', 'approve')
    expect(f.read(runId).status).toBe('completed')
    f.db.close()
  })

  it('asks again for a workspace that joined while the card waited', async () => {
    const f = setup(WORKTREE, {
      inspectRepository: async () => ({ state: 'unknown' })
    })
    const runId = await deliveryCard(f)
    await f.advance(runId, 'draft-pr')
    addMember(f, 'web')
    await f.answer(runId, 'draft-pr', 'approve')

    expect(f.read(runId).status).toBe('running')
    expect(f.lastBody()).toContain('Review never checked web.')
    await f.answer(runId, 'draft-pr', 'approve')
    expect(f.read(runId).status).toBe('completed')
    f.db.close()
  })

  it.each([
    ['could not be read', { on: true, head: B }],
    ['held uncommitted files', { dirty: true }]
  ])('does not show proof as confirmed when the workspace %s', async (_name, change) => {
    const { broken, gates } = breakableReads()
    const f = setup(WORKTREE, gates)
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    Object.assign(broken, change)
    await f.answer(runId, 'tech-spec', 'approve')

    expect(f.read(runId).currentStageId).toBe('implement')
    expect(f.read(runId).stages['tech-spec']!.applicability?.service?.applicability).toBe(
      'unavailable'
    )
    expect(f.completion(runId, 'tech-spec')).toEqual({ kind: 'inputs-unknown' })
    f.db.close()
  })
})

describe('a check that does not pass', () => {
  it('names changed proof on its card, and a skip records that it no longer applies', async () => {
    const clock = { ms: Date.parse('2026-01-01T00:00:00Z') }
    const f = setup(WORKTREE, {
      ...pullRequestAt(() => A),
      nowIso: () => new Date(clock.ms).toISOString()
    })
    const runId = await f.fixedOnA()
    await f.review(runId)
    await f.advance(runId, 'review')
    f.moveTo(B)
    for (let i = 0; i < 4; i++) {
      await f.advance(runId, 'draft-pr')
      clock.ms += 61_000
    }

    expect(f.lastBody()).toContain('Fix was accepted at aaaaaaaa, but service is now at bbbbbbbb.')
    expect(f.read(runId).stages.fix!.applicability?.service?.applicability).toBe('stale')
    await f.answer(runId, 'draft-pr', 'skip')
    expect(f.read(runId).status).toBe('completed')
    expect(f.completion(runId, 'fix')).toEqual({ kind: 'input-changed' })
    f.db.close()
  })

  it('does not ask the owner while a just-pushed commit may still be cached', async () => {
    const pr = { head: A }
    const f = setup(
      WORKTREE,
      pullRequestAt(() => pr.head)
    )
    const runId = await f.apply('feature', 'draft-pr')
    f.moveTo(B)
    for (let i = 0; i < 4; i++) {
      expect((await f.advance(runId, 'draft-pr')).outcome).toBe('check-error')
    }
    pr.head = B

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('passed')
    expect(f.cards(runId)).toEqual([])
    f.db.close()
  })
})

describe('a read that fails', () => {
  it('still voids a result for a commit the workspace has left', async () => {
    let failNext = false
    let service = A
    const f = setup([...TWO], {
      readWorkspaceState: async (query) => {
        const isService = query.workspaceId === 'worktree:service'
        if (isService && failNext) {
          failNext = false
          throw new Error('host unreachable')
        }
        return cleanState(isService ? service : A)
      },
      runSnapshot: async (request) => {
        if (request.workspaceId === 'worktree:web') {
          service = B
        }
        return ran(0)
      }
    })
    const runId = await f.apply('feature', 'implement')
    failNext = true

    expect((await f.advance(runId, 'implement')).outcome).toBe('check-error')
    expect(f.read(runId).stages.implement!.gateResults[0]!.reason).toBe('member_changed')
    f.db.close()
  })

  it('keeps the commit the delivery gate had just read', async () => {
    const { broken, gates } = breakableReads()
    const f = setup(WORKTREE, {
      ...gates,
      inspectRepository: async (query) => {
        if (query.kind === 'default-base') {
          return { state: 'missing' }
        }
        broken.on = true
        return {
          state: 'draft',
          identity: { provider: 'github', repo: 'o/r', number: 1 },
          headSha: queriedHead(query)
        }
      }
    })
    const runId = await f.fixedOnA()
    await f.review(runId)
    await f.advance(runId, 'review')
    broken.head = B

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('but service is now at bbbbbbbb')
    f.db.close()
  })
})

describe('stored proof that no longer fits', () => {
  it('reads a record from a newer version as unavailable instead of failing the check', async () => {
    const f = setup()
    const runId = await f.fixedOnA()
    const run = f.read(runId)
    Object.assign(run.stages.fix!.gateResults.at(-1)!, { checkResult: { version: 2 } })
    f.runs.commitRun(run)
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('passed')
    expect(f.read(runId).stages.fix!.applicability?.service?.reasons).toEqual([
      'unsupported_version'
    ])
    f.db.close()
  })

  it('asks when the workspace holding the locked test has left the workstream', async () => {
    const f = setup([...TWO])
    const runId = await f.fixedOnA()
    f.ws.removeMember('ws_1', 'service')
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('Fix was checked on service, which is no longer in the')
    await f.answer(runId, 'review', 'approve')
    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('passed')
    expect(f.cards(runId)).toHaveLength(1)
    f.db.close()
  })
})

/** Fails review rounds until the stage's card is filed. */
async function failUntilAsked(f: Proof, runId: string) {
  while (f.read(runId).stages.review!.decisions.every((card) => card.state !== 'pending')) {
    await f.engine.recordReviewerVerdict(project, {
      runId,
      stageId: 'review',
      bySessionId: 'tool:reviewer',
      status: 'fail',
      summary: 'Still wrong.',
      findingKeys: ['k']
    })
  }
}

describe('accepting a review at the round cap', () => {
  it('does not carry the accept over to a later commit', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'review')
    await failUntilAsked(f, runId)
    await f.answer(runId, 'review', 'accept')
    f.moveTo(B)

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain(
      'Review was accepted at aaaaaaaa, but service is now at bbbbbbbb.'
    )
    f.db.close()
  })

  it('does not apply an accept when the commit moved while the card waited', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'review')
    await failUntilAsked(f, runId)
    f.moveTo(B)
    await f.answer(runId, 'review', 'accept')

    expect(f.read(runId).currentStageId).toBe('review')
    expect(f.lastBody()).toContain('your approval was not applied')
    f.db.close()
  })

  it('names the earlier proof that changed, so the accept answers for it', async () => {
    const f = setup()
    const runId = await f.fixedOnA()
    f.moveTo(B)
    await failUntilAsked(f, runId)

    expect(f.lastBody()).toContain('Fix was accepted at aaaaaaaa, but service is now at bbbbbbbb.')
    expect(f.cards(runId).at(-1)).toMatchObject({ kind: 'round-cap', covers: ['fix'] })
    await f.answer(runId, 'review', 'accept')
    expect(f.read(runId).currentStageId).toBe('draft-pr')
    f.db.close()
  })

  it('refuses a card that named no commit while required proof is stale', async () => {
    const f = setup()
    const runId = await f.fixedOnA()
    await failUntilAsked(f, runId)
    const run = f.read(runId)
    delete run.stages.review!.decisions.at(-1)!.inputs
    f.runs.commitRun(run)
    f.moveTo(B)
    await f.answer(runId, 'review', 'accept')

    expect(f.read(runId).currentStageId).toBe('review')
    expect(f.lastBody()).toContain('Fix was accepted at aaaaaaaa, but service is now at bbbbbbbb.')
    f.db.close()
  })
})

describe('an approval that was not applied', () => {
  it.each([
    { actor: 'paired-desktop', floor: 'advisory' },
    { actor: 'phone', floor: 'required-stage' }
  ] as const)('asks again at $floor after an answer from $actor', async ({ actor, floor }) => {
    const f = setup()
    const runId = await f.apply('feature', 'tech-spec')
    await f.engine.recordVerdict(project, {
      runId,
      stageId: 'tech-spec',
      memberKey: 'service',
      bySessionId: 'peer',
      status: 'pass',
      reviewedHeadOid: A,
      relayed: true
    })
    await f.advance(runId, 'tech-spec')
    f.moveTo(B)
    f.ws.settleDecision({
      scopeId: 'ws_1',
      decisionId: f.cards(runId).at(-1)!.decisionId,
      optionId: 'approve',
      text: null,
      settledBy: 'paired-device',
      actor
    })
    await syncScopeEvents(project, { runs: f.runs, engine: f.engine, scope: f.scope }, Infinity)

    expect(f.cards(runId)).toMatchObject([{ notApplied: true }, { state: 'pending' }])
    expect(f.asked.mock.calls.at(-1)![1].floor).toBe(floor)
    f.db.close()
  })

  it('covers nothing once its replacement is sent back', async () => {
    const f = setup([...TWO])
    const runId = await f.fixedOnA()
    f.moveTo(B)
    await f.review(runId)
    await f.advance(runId, 'review')
    f.moveTo(C, 'web')
    await f.answer(runId, 'review', 'approve')
    expect(f.lastBody()).toContain('Fix was accepted at aaaaaaaa, but service is now at bbbbbbbb.')
    await f.answer(runId, 'review', 'send-back')
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain('Fix was accepted at aaaaaaaa, but service is now at bbbbbbbb.')
    f.db.close()
  })

  it('is not recorded as letting the check it was about past', async () => {
    const f = setup(WORKTREE, {
      inspectRepository: async () => {
        throw new Error('offline')
      }
    })
    const runId = await f.fixedOnA()
    await f.review(runId)
    await f.advance(runId, 'review')
    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    f.moveTo(B)
    await f.answer(runId, 'draft-pr', 'approve')
    await f.answer(runId, 'draft-pr', 'approve')

    expect(f.read(runId).status).toBe('completed')
    const answers = f.runs.replay.ledger
      .records(project, runId)
      .flatMap((record) => (record.record === 'decision' ? [record.overrides.length] : []))
    expect(answers).toEqual([0, 1])
    f.db.close()
  })
})

describe('what a stage says about its own proof', () => {
  it('stops saying it applies when the owner approves a later commit', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    f.moveTo(B)
    await f.answer(runId, 'tech-spec', 'approve')
    await f.answer(runId, 'tech-spec', 'approve')

    expect(f.read(runId).currentStageId).toBe('implement')
    expect(f.read(runId).stages['tech-spec']!.applicability?.service).toMatchObject({
      applicability: 'stale',
      reasons: ['input_changed']
    })
    f.db.close()
  })

  it('stops saying it applies when the reviewer rejects the work before the owner approves', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    await f.engine.recordReviewerVerdict(project, {
      runId,
      stageId: 'tech-spec',
      bySessionId: 'tool:reviewer',
      status: 'fail',
      summary: 'Missed a case.'
    })
    await f.answer(runId, 'tech-spec', 'approve')

    expect(f.read(runId).currentStageId).toBe('implement')
    expect(f.read(runId).stages['tech-spec']!.applicability?.service).toMatchObject({
      applicability: 'stale',
      reasons: ['config_changed']
    })
    f.db.close()
  })

  it('drops what an earlier check said once a later one cannot verify', async () => {
    const f = setup()
    const runId = await f.apply('feature', 'tech-spec')
    await f.review(runId, 'tech-spec')
    await f.advance(runId, 'tech-spec')
    await f.answer(runId, 'tech-spec', 'send-back')
    f.moveTo(B)
    await f.engine.recordVerdict(project, {
      runId,
      stageId: 'tech-spec',
      memberKey: 'service',
      bySessionId: 'peer',
      status: 'pass',
      reviewedHeadOid: B,
      relayed: true
    })
    await f.advance(runId, 'tech-spec')

    expect(f.read(runId).stages['tech-spec']!.applicability?.service).toBeUndefined()
    f.db.close()
  })
})

describe('a commit the gate read before the closing scope read failed', () => {
  it('still retires the approval given on the earlier one', async () => {
    const f = setup()
    const runId = await approvedReviewOnA(f)
    f.moveTo(B)
    const get = f.scope.get.bind(f.scope)
    let calls = 0
    const spy = vi.spyOn(f.scope, 'get').mockImplementation(async (...args) => {
      if (++calls === 2) {
        throw new Error('request timed out')
      }
      return get(...args)
    })
    await expect(f.advance(runId, 'draft-pr')).rejects.toThrow('request timed out')
    spy.mockRestore()
    f.moveTo(A)

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')
    f.db.close()
  })
})

describe('a pull request that stays behind a moving workspace', () => {
  it('still asks the owner', async () => {
    const clock = { ms: Date.parse('2026-01-01T00:00:00Z') }
    const f = setup(WORKTREE, {
      ...pullRequestAt(() => A),
      nowIso: () => new Date(clock.ms).toISOString()
    })
    const runId = await f.apply('feature', 'draft-pr')
    for (const local of ['1', '2', '3', '4']) {
      f.moveTo(local.repeat(40))
      await f.advance(runId, 'draft-pr')
      clock.ms += 120_000
    }

    expect(f.cards(runId)).toMatchObject([{ kind: 'check-errors', state: 'pending' }])
    f.db.close()
  })
})

describe('an answer whose workspaces could not be listed', () => {
  it('waits for the next sync, which holds it to the commit it was given on', async () => {
    const f = setup(WORKTREE, noSnapshots)
    const runId = await f.apply('bug-fix', 'reproduce')
    await f.advance(runId, 'reproduce')
    await f.advance(runId, 'fix')
    const sync = () =>
      syncScopeEvents(project, { runs: f.runs, engine: f.engine, scope: f.scope }, Infinity)
    await sync()
    f.moveTo(B)
    f.ws.settleDecision({
      scopeId: 'ws_1',
      decisionId: f.cards(runId).at(-1)!.decisionId,
      optionId: 'approve',
      text: null,
      settledBy: 'owner'
    })
    const spy = vi.spyOn(f.scope, 'get').mockRejectedValueOnce(new Error('request timed out'))
    await expect(sync()).rejects.toThrow('request timed out')
    expect(f.cards(runId).at(-1)!.state).toBe('pending')
    spy.mockRestore()

    await sync()
    expect(f.cards(runId)).toMatchObject([
      { state: 'settled', notApplied: true },
      { state: 'pending' }
    ])
    expect(f.read(runId).currentStageId).toBe('fix')
    f.db.close()
  })
})
