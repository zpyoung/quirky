import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallFault } from '../experiments/scripted-trials.fixture'
import {
  CANDIDATE,
  configuration,
  COHORT,
  deployment,
  FOLLOW_UP,
  GRACE,
  outcomeOf,
  PRIOR,
  qualification,
  sha,
  START,
  verdictFor,
  WINDOW
} from './deployment-fixtures'
import { replayDeployment } from './deployment-lifecycle'
import {
  candidateOf,
  codesOf,
  DeploymentScene,
  failedCheck,
  MINUTE,
  orDead,
  person,
  PROJECT,
  reviewerSession
} from './deployment-scene.fixture'
import { disableTrials } from './deployment-service'
import { selectionRequestSchema } from './selection-owner'

const FAULTS: CallFault[] = ['lose-request', 'lose-answer', 'hang-before', 'hang-after']

let scene: DeploymentScene

beforeEach(() => {
  scene = new DeploymentScene()
})
afterEach(() => scene.db.close())

describe('creating', () => {
  it('opens one deployment per operation and refuses other content under the same one', () => {
    const first = scene.create()
    expect(first).toMatchObject({ ok: true })
    expect(scene.create()).toEqual({ ...first, replayed: true })
    expect(codesOf(scene.create('create-1', { salt: 'other' }))).toEqual(['deployment_conflict'])
    const elsewhere = { cohort: { ...COHORT, risk: 'low' } }
    expect(codesOf(scene.create('create-1', elsewhere))).toEqual(['deployment_conflict'])
    expect(codesOf(scene.create('create-2', {}, { projectKey: 'other-project' }))).toEqual([
      'cohort_other_project'
    ])
  })

  it('keeps who created it, who can not approve it either', async () => {
    const actor = reviewerSession
    const trial = scene.open('create-1', {}, actor)
    expect(codesOf(scene.create())).toEqual(['deployment_conflict'])
    trial.approve('limited')
    expect(codesOf(await trial.start())).toEqual(['review_approval_missing', 'approver_is_author'])
    expect(trial.read().lifecycle.deployment.createdBy).toEqual(actor)
  })

  it('allows one open deployment per candidate, and no second try after harm', async () => {
    const trial = await scene.running()
    expect(codesOf(scene.create('create-2'))).toEqual(['candidate_already_deployed'])
    const { runId } = scene.owner.startRunIn('candidate')
    scene.owner.outcomes.set(runId, outcomeOf(runId, scene.owner.now, failedCheck))
    await trial.check()
    await trial.wait(FOLLOW_UP + GRACE)
    expect(trial.read()).toMatchObject({ isOpen: false, lifecycle: { phase: 'rolled-back' } })
    expect(codesOf(scene.create('create-2'))).toEqual(['candidate_failed_before'])
  })
})

describe('deciding', () => {
  it('sends an approved start once, with the approval and all the owner needs to draw', async () => {
    const trial = scene.open()
    trial.approve('limited')
    const by = trial.action()
    expect(await trial.start(qualification, by)).toMatchObject({ ok: true })
    expect(await trial.start(qualification, by)).toMatchObject({ ok: true, replayed: true })
    const ownerApproval = trial.read().lifecycle.approvals.find(({ kind }) => kind === 'owner')
    expect(scene.owner.requests).toMatchObject([
      {
        approvalId: ownerApproval?.id,
        trial: { id: trial.key.stateId, salt: deployment.salt, exposure: deployment.exposure }
      }
    ])
    expect(trial.sends()).toMatchObject([{ status: 'closed' }])
    const other = { ...qualification, holdoutUses: null }
    expect(codesOf(await trial.start(other, by))).toEqual(['operation_conflict'])
  })

  it('sends nothing for a repeated action, whose start may no longer be allowed', async () => {
    const trial = scene.open()
    trial.approve('limited', { expiresAt: scene.owner.now + MINUTE })
    const by = trial.action()
    scene.owner.faultOf = (call) => (call === 'apply' ? 'lose-request' : null)
    await trial.start(qualification, by)
    scene.owner.now += 5 * MINUTE
    scene.owner.faultOf = (call) => (call === 'read' ? 'lose-request' : null)
    expect(await trial.start(qualification, by)).toMatchObject({ ok: true, replayed: true })
    expect(scene.owner.writes).toEqual([])
    scene.owner.faultOf = () => null
    await trial.check()
    expect(trial.codes()).toContain('approval_expired')
  })

  it('answers the repeat of a rejection that ended the trial', async () => {
    const trial = await scene.running()
    const by = trial.action()
    const reject = () => trial.decide('limited', 'owner', person, { ...by, decision: 'rejected' })
    expect(reject().ok).toBe(true)
    expect(trial.phase()).toBe('rolling-back')
    expect(reject()).toMatchObject({ ok: true, replayed: true })
  })

  it('takes no approval of a person from anybody else', async () => {
    const trial = scene.open()
    for (const actor of [reviewerSession, { kind: 'plugin', id: 'evaluator' } as const]) {
      expect(codesOf(trial.decide('limited', 'owner', actor))).toEqual(['owner_is_not_a_user'])
    }
    trial.decide('limited', 'review', reviewerSession)
    expect(codesOf(await trial.start())).toContain('owner_approval_missing')
    expect(scene.owner.requests).toEqual([])
  })

  it('refuses a stale screen, but not the repeat of an action that was saved', async () => {
    const trial = scene.open()
    const { revision } = trial.read()
    const by = { operationId: 'approve-1', expectedRevision: revision }
    expect(trial.decide('limited', 'owner', person, by).ok).toBe(true)
    scene.owner.now += 5
    expect(trial.decide('limited', 'owner', person, by).ok).toBe(true)
    expect(trial.read().lifecycle.approvals).toHaveLength(1)
    const late = { operationId: 'approve-2', expectedRevision: revision }
    expect(codesOf(trial.decide('limited', 'review', reviewerSession, late))).toEqual([
      'state_changed'
    ])
    expect(codesOf(await trial.start(qualification, late))).toEqual(['state_changed'])
  })

  it('refuses a result that our own runner never stored', async () => {
    const trial = scene.open()
    trial.approve('limited')
    const invented = {
      ...qualification,
      verdict: verdictFor(CANDIDATE, { correct: 1, cost: 1 })
    }
    expect(codesOf(await trial.start(invented))).toEqual(['verdict_not_recorded'])
  })

  it('counts runs drawn since the last check before it promotes', async () => {
    const trial = await scene.promotable()
    trial.approve('promotion')
    const known = trial.read().lifecycle.assignments.length
    scene.owner.now = START + WINDOW - 1
    scene.owner.startRunIn('baseline')
    scene.owner.now = START + WINDOW
    expect(codesOf(await trial.promote())).toContain('follow_up_outstanding')
    expect(trial.read().lifecycle.assignments.length).toBeGreaterThan(known)
    expect(trial.phase()).toBe('limited')
  })
})

describe('promoting', () => {
  it('reads the outcomes first, and leaves out a candidate that failed since the last check', async () => {
    const trial = await scene.promotable()
    trial.approve('promotion')
    scene.correct(scene.drawnIn('candidate')[0])
    const by = trial.action()
    const refusal = { ok: false, reasons: [{ code: 'critical_regression' }, {}] }
    expect(await trial.promote(by)).toMatchObject(refusal)
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.selection.active).toEqual(PRIOR)
  })

  it('waits while nobody can say how the runs went', async () => {
    const trial = await scene.promotable()
    trial.approve('promotion')
    scene.outcomes = { read: () => Promise.reject(new Error('down')) }
    expect(codesOf(await trial.promote())).toEqual(['outcomes_unreachable'])
    expect(trial.phase()).toBe('limited')
  })

  it('does not say it promoted when it ended the trial instead', async () => {
    const trial = await scene.promotable()
    trial.approve('promotion')
    scene.owner.providers = sha('9')
    const by = trial.action()
    const refusal = { ok: false, reasons: [{ code: 'provider_drift' }, {}] }
    expect(await trial.promote(by)).toMatchObject(refusal)
    expect(await trial.promote(by)).toMatchObject(refusal)
    expect(trial.phase()).toBe('rolled-back')
  })
})

describe('a lost answer', () => {
  it.each(FAULTS)('starts the trial once after: %s', async (fault) => {
    const trial = scene.open()
    trial.approve('limited')
    let isDone = false
    scene.owner.faultOf = (call) => {
      if (isDone || call !== 'apply') {
        return null
      }
      isDone = true
      return fault
    }
    await orDead(trial.start())
    expect(trial.phase()).toBe('starting-limited')
    expect(trial.sends()).toMatchObject([{ status: 'unknown', failures: 1 }])
    const hasLanded = scene.owner.writes.length === 1
    if (hasLanded) {
      scene.owner.now += 10
      scene.owner.startRunIn('candidate')
    }
    scene.restart()
    await trial.wait()
    expect(trial.phase()).toBe('limited')
    expect(scene.owner.writes).toHaveLength(1)
    // it is looked up, and sent again only when it never landed
    expect(scene.owner.requests).toHaveLength(1)
    expect(trial.read().lifecycle).toMatchObject({
      trialStartedAt: hasLanded ? START : START + MINUTE
    })
    expect(trial.read().lifecycle.assignments).toHaveLength(scene.owner.drawn.length)
  })

  it.each(FAULTS)('ends well after %s in any single call', async (fault) => {
    for (let broken = 1; broken <= 14; broken += 1) {
      scene.db.close()
      scene = new DeploymentScene()
      scene.owner.faultOf = (_, index) => (index === broken ? fault : null)
      const trial = scene.open()
      trial.approve('limited')
      const by = trial.action()
      await orDead(trial.start(qualification, by))
      if (trial.phase() === 'draft') {
        await orDead(trial.start(qualification, by))
      }
      for (let step = 0; step < 4; step += 1) {
        await orDead(trial.wait())
      }
      const { runId } = scene.owner.startRunIn('candidate')
      scene.owner.outcomes.set(runId, outcomeOf(runId, scene.owner.now, failedCheck))
      for (let step = 0; step < 4; step += 1) {
        await orDead(trial.wait())
      }
      expect(trial.phase()).toBe('rolled-back')
      expect(scene.owner.writes).toMatchObject([
        { trialDeploymentId: trial.key.stateId },
        { trialDeploymentId: null, active: PRIOR }
      ])
      const { lifecycle } = trial.read()
      expect(lifecycle.exposedRunIds).toEqual(
        scene.owner.drawn.filter(({ arm }) => arm === 'candidate').map((entry) => entry.runId)
      )
      expect(
        replayDeployment(
          lifecycle.deployment,
          lifecycle.history.map(({ event }) => event)
        )
      ).toEqual(lifecycle)
    }
  })

  it('sends one restore when two steps overlap', async () => {
    const trial = await scene.running()
    trial.stop()
    await Promise.all([trial.check(), trial.check()])
    expect(scene.owner.requests).toHaveLength(2)
    expect(trial.phase()).toBe('rolled-back')
  })
})

describe('stopping', () => {
  it('stops at once while the owner is unreachable, and restores when it is back', async () => {
    const trial = await scene.running()
    scene.owner.isDown = true
    expect(trial.stop('stop-1')).toMatchObject({ ok: true })
    expect(trial.stop('stop-1')).toMatchObject({ ok: true, replayed: true })
    expect(trial.phase()).toBe('rolling-back')
    expect(trial.sends()).toMatchObject([{ status: 'closed' }, { status: 'unknown', failures: 0 }])
    // the owner still draws until the restore lands
    const { runId } = scene.owner.startRunIn('candidate')
    expect(await trial.check()).toMatchObject({
      isOpen: true,
      problems: [{ code: 'owner_unreachable' }]
    })
    scene.owner.isDown = false
    scene.restart()
    await trial.wait()
    expect(scene.owner.selection).toMatchObject({ active: PRIOR, trialDeploymentId: null })
    expect(scene.owner.writes).toHaveLength(2)
    expect(scene.owner.requests.at(-1)).toMatchObject({ approvalId: null, trial: null })
    expect(trial.read().lifecycle).toMatchObject({ phase: 'rolled-back', exposedRunIds: [runId] })
  })

  it.each(['before', 'after'])(
    'undoes a start that lands %s the restore that replaced it',
    async (order) => {
      const trial = scene.open()
      trial.approve('limited')
      scene.owner.faultOf = (call) => (call === 'apply' ? 'lose-request' : null)
      await trial.start()
      scene.owner.faultOf = () => null
      const start = selectionRequestSchema.parse(trial.sends()[0].request)
      trial.stop()
      if (order === 'before') {
        scene.owner.deliver(start)
        scene.owner.startRunIn('candidate')
      }
      await trial.wait()
      if (order === 'after') {
        scene.owner.deliver(start)
      }
      await trial.wait()
      expect(trial.phase()).toBe('rolled-back')
      expect(scene.owner.selection).toMatchObject({ active: PRIOR, trialDeploymentId: null })
      expect(trial.read().lifecycle.exposedRunIds).toHaveLength(
        scene.owner.drawn.filter(({ arm }) => arm === 'candidate').length
      )
      expect(trial.sends().every(({ status }) => status === 'closed')).toBe(true)
    }
  )

  it('ends a start that the owner refuses, or that nobody could deliver in time', async () => {
    const refused = scene.open()
    refused.approve('limited')
    scene.owner.refusalOf = ({ trial }) =>
      trial ? { code: 'approval_used', subject: null, evidenceIds: [] } : null
    await refused.start()
    expect(refused.phase()).toBe('rolling-back')
    await refused.wait()
    expect(refused.phase()).toBe('rolled-back')
    expect(refused.codes()).toContain('approval_used')

    scene.owner.refusalOf = () => null
    const late = scene.open('create-2', { candidate: candidateOf(configuration('e', 'd')) })
    const evidence = scene.evidenceFor(configuration('e', 'd'))
    const expiresAt = scene.owner.now + MINUTE
    late.decide('limited', 'review', reviewerSession, { expiresAt })
    late.decide('limited', 'owner', person, { expiresAt })
    scene.owner.faultOf = (call) => (call === 'apply' ? 'lose-request' : null)
    expect(await late.start(evidence)).toMatchObject({ ok: true })
    scene.owner.faultOf = () => null
    await late.wait()
    expect(late.codes()).toContain('approval_expired')
    expect(scene.owner.writes.some(({ trialDeploymentId }) => trialDeploymentId !== null)).toBe(
      false
    )
  })

  it('stops on a critical failure even while the owner is unreachable', async () => {
    const trial = await scene.running()
    const { runId } = scene.owner.startRunIn('candidate')
    await trial.check()
    scene.owner.isDown = true
    scene.owner.outcomes.set(runId, outcomeOf(runId, scene.owner.now, failedCheck))
    await trial.check()
    expect(trial.phase()).toBe('rolling-back')
    expect(trial.codes()).toContain('critical_regression')
  })

  it.each([
    ['usage_unknown', () => (scene.owner.spend = null)],
    [
      'usage_unknown',
      () =>
        (scene.owner.spend = {
          costMicros: { spent: 5, held: null },
          activeMs: { spent: 0, held: 0 }
        })
    ],
    [
      'budget_exceeded',
      () =>
        (scene.owner.spend = {
          costMicros: { spent: deployment.limits.costMicros, held: 0 },
          activeMs: { spent: 0, held: 0 }
        })
    ],
    ['provider_drift', () => (scene.owner.providers = sha('9'))],
    ['exposure_ended', () => (scene.owner.now = deployment.exposure.endsAt)]
  ])('ends a trial at a scheduled check: %s', async (code, change) => {
    const trial = await scene.running()
    await trial.check()
    const { revision } = trial.read()
    await trial.check()
    expect(trial.read().revision).toBe(revision)
    change()
    await trial.check()
    expect(trial.codes()).toContain(code)
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.selection).toMatchObject({ active: PRIOR, trialDeploymentId: null })
  })

  it('turns trials off without touching a promotion, whatever else is unreadable', async () => {
    const inService = await scene.promoted()
    const broken = scene.open('create-2', { candidate: candidateOf(configuration('1', 'd')) })
    const draft = scene.open('create-3', { candidate: candidateOf(configuration('2', 'd')) })
    scene.damage(broken.key)
    const results = disableTrials(scene.records, PROJECT, 'off-1', person, scene.owner.now)
    expect(results).toHaveLength(2)
    expect(results.find(({ key }) => key.stateId === broken.key.stateId)?.result).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_unreadable' }]
    })
    expect(draft.phase()).toBe('cancelled')
    expect(inService.phase()).toBe('promoted')
  })
})

describe('two deployments', () => {
  it('lets one of two starts take the cohort and leaves its trial alone', async () => {
    const other = configuration('e', 'd')
    const first = scene.open()
    const second = scene.open('create-2', { candidate: candidateOf(other) })
    first.approve('limited')
    second.approve('limited')
    const lost: CallFault[] = ['lose-request']
    scene.owner.faultOf = (call) => (call === 'apply' ? (lost.pop() ?? null) : null)
    await second.start(scene.evidenceFor(other))
    await first.start()
    expect(first.phase()).toBe('limited')
    await second.wait()
    expect(second.phase()).toBe('stopped')
    await first.check()
    expect(first.phase()).toBe('limited')
    expect(scene.owner.selection.trialDeploymentId).toBe(first.key.stateId)
  })
})

describe('a promotion', () => {
  it('ends when its providers change', async () => {
    const trial = await scene.promoted()
    expect(scene.owner.selection.active).toEqual(CANDIDATE)
    scene.owner.providers = null
    await trial.check()
    expect(trial.phase()).toBe('promoted')
    scene.owner.providers = sha('9')
    await trial.check()
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.selection.active).toEqual(PRIOR)
  })

  it('ends when a person selects something else, which stays', async () => {
    const trial = await scene.promoted()
    const theirs = configuration('e', 'f')
    scene.owner.edit(theirs)
    const { length } = scene.owner.requests
    await trial.check()
    expect(trial.phase()).toBe('rolled-back')
    expect(trial.codes()).toContain('selection_edited_elsewhere')
    expect(scene.owner.selection.active).toEqual(theirs)
    expect(scene.owner.requests).toHaveLength(length)
  })
})
