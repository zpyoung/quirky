import { describe, expect, it } from 'vitest'
import { configurationDigest, type ConfigurationRef } from '../evidence/evidence-records'
import { assessExposure, type Approval } from './approval-checks'
import { approveRoute, reopenApprovedRoute } from './approved-route'
import type { DeploymentEvent } from './deployment-events'
import { deploymentEventSchema } from './deployment-events'
import {
  approve,
  CANDIDATE,
  configuration,
  COST,
  deployment,
  evidence,
  FOLLOW_UP,
  GRACE,
  holdoutQualification,
  outcomeOf,
  PRIOR,
  qualification,
  QUALITY,
  run,
  selection,
  sha,
  START,
  usage,
  verdictFor,
  WINDOW
} from './deployment-fixtures'
import { foldDeployment, replayDeployment } from './deployment-lifecycle'
import { deploymentDigest, type Deployment, type SelectionState } from './deployment-record'
import { openDeployment, type DeploymentState } from './deployment-state'
import { promotionStatus } from './deployment-trial'
import type { LiveOutcome } from './live-outcome'
import { dispatchProblem, type AssignableRun } from './run-assignment'
import type { SelectionCommand } from './selection-command'

type Body = DeploymentEvent extends infer Event
  ? Event extends DeploymentEvent
    ? Omit<Event, 'eventId' | 'at'>
    : never
  : never

const actor = { kind: 'user', id: 'owner-person' } as const
const codesOf = (reasons: { code: string }[]) => reasons.map(({ code }) => code)

/** One deployment with the execution owner's side of the conversation. */
class Trial {
  state: DeploymentState
  selection: SelectionState = selection
  at = START
  private events = 0

  constructor(record: Deployment = deployment) {
    const opened = openDeployment(record, [])
    if (!opened.ok) {
      throw new Error(codesOf(opened.reasons).join())
    }
    this.state = opened.state
  }

  event(body: Body): DeploymentEvent {
    this.events += 1
    return deploymentEventSchema.parse({ ...body, eventId: `event-${this.events}`, at: this.at })
  }

  send(body: Body) {
    return this.deliver(this.event(body))
  }

  deliver(event: DeploymentEvent) {
    const step = foldDeployment(this.state, event)
    this.state = step.state
    return step
  }

  get owner() {
    return { selection: this.selection, usage, providers: deployment.stopRules.providers }
  }

  approve(phase: Approval['phase'], change: Partial<Approval> = {}) {
    const record = this.state.deployment
    for (const kind of ['review', 'owner'] as const) {
      const grantedAt = phase === 'promotion' ? this.at : START
      this.send({
        type: 'approve',
        approval: approve(phase, kind, { grantedAt, ...change }, record)
      })
    }
    return this
  }

  apply(command: SelectionCommand | null) {
    if (command?.expectedRevision !== this.selection.revision) {
      throw new Error('compare_and_swap_failed')
    }
    this.selection = command.next
    this.send({ type: 'applied', commandId: command.commandId, selection: this.selection })
  }

  start(change: Partial<Approval> = {}) {
    this.approve('limited', change)
    const step = this.send({
      type: 'start-limited',
      selection: this.selection,
      evidence: qualification
    })
    this.apply(step.command)
    return this
  }

  assign(taskId: string, change: Partial<AssignableRun> = {}) {
    const { outcome } = this.send({
      type: 'assign',
      ...this.owner,
      run: run(taskId, change),
      otherTrials: []
    })
    return outcome.ok ? outcome.assignment : null
  }

  /** Assigns new tasks until the candidate has `count` runs, and returns those. */
  assignCandidates(count: number): string[] {
    const runs: string[] = []
    for (let index = 0; runs.length < count; index += 1) {
      const assignment = this.assign(`task-${index}`)
      if (assignment?.arm === 'candidate') {
        runs.push(assignment.runId)
      }
    }
    return runs
  }

  report(runId: string, change: Partial<LiveOutcome> = {}) {
    return this.send({ type: 'outcome', outcome: outcomeOf(runId, this.at, change) })
  }

  reportAll(change: (arm: string) => Partial<LiveOutcome> = () => ({})) {
    for (const { runId, arm } of this.state.assignments) {
      if (arm !== 'excluded' && !this.state.stoppedAt) {
        this.report(runId, change(arm))
      }
    }
  }

  /** A clean trial that is ready to be promoted. */
  finish() {
    this.start().assignCandidates(60)
    while (this.state.assignments.filter(({ arm }) => arm === 'baseline').length < 60) {
      this.assign(`more-${this.state.assignments.length}`)
    }
    this.at = START + FOLLOW_UP
    this.reportAll()
    this.at = START + WINDOW
    return this
  }

  promote() {
    this.approve('promotion')
    return this.send({ type: 'promote', ...this.owner })
  }
}

const failure: Partial<LiveOutcome> = {
  status: 'pending',
  constraints: [{ id: 'permissions', status: 'failed' }]
}

describe('starting', () => {
  it('shows a shadow block without any effect outside the record', () => {
    const trial = new Trial({ ...deployment, shadow: 'required' })
    trial.approve('limited')
    const early = trial.send({ type: 'start-limited', selection, evidence: qualification })
    expect(early.outcome).toMatchObject({ ok: false, reasons: [{ code: 'shadow_required' }] })
    trial.approve('shadow')
    expect(trial.send({ type: 'start-shadow', selection })).toMatchObject({
      state: { phase: 'shadow' },
      command: null
    })
    expect(trial.send({ type: 'check', ...trial.owner }).command).toBeNull()
    expect(trial.assign('task-1')).toBeNull()
    const spent = { ...usage, costMicros: { spent: 1_000_000, remaining: 0 } }
    expect(trial.send({ type: 'check', ...trial.owner, usage: spent })).toMatchObject({
      state: { phase: 'cancelled', reasons: [{ code: 'budget_exceeded' }] },
      command: null
    })
  })

  it('refuses without approvals or qualification and changes nothing', () => {
    const trial = new Trial()
    const before = trial.state
    const step = trial.send({
      type: 'start-limited',
      selection,
      evidence: { ...qualification, verdict: null }
    })
    expect(step.outcome.ok ? [] : codesOf(step.outcome.reasons)).toEqual([
      'review_approval_missing',
      'owner_approval_missing',
      'verdict_missing'
    ])
    expect(step.state).toBe(before)
  })

  it('names only the approvals it relied on', () => {
    const trial = new Trial()
    const old = { id: 'expired', grantedAt: 0, expiresAt: START }
    trial.send({ type: 'approve', approval: approve('limited', 'owner', old) })
    trial.start()
    expect(trial.state.history.at(-2)?.reasons).toMatchObject([
      {
        code: 'trial_authorized',
        evidenceIds: ['limited-review', 'limited-owner', qualification.verdict?.id]
      }
    ])
  })

  it('needs approvals given after the result they rely on', () => {
    const trial = new Trial().approve('limited')
    const verdict = verdictFor(CANDIDATE, { correct: 0.9, cost: 90 }, { decidedAt: START + 1 })
    trial.at = START + 2
    const { outcome } = trial.send({
      type: 'start-limited',
      selection,
      evidence: { ...qualification, verdict }
    })
    expect(outcome.ok ? [] : codesOf(outcome.reasons)).toContain('approval_before_evidence')
  })

  it('refuses the evaluator as approver and a trial that can not finish in time', () => {
    const trial = new Trial().approve('limited')
    const evaluator = { kind: 'user', id: 'owner-person' } as const
    const verdict = verdictFor(CANDIDATE, { correct: 0.9, cost: 90 }, { evaluator })
    trial.at = deployment.exposure.endsAt - WINDOW
    const { outcome } = trial.send({
      type: 'start-limited',
      selection,
      evidence: { ...qualification, verdict }
    })
    expect(outcome.ok ? [] : codesOf(outcome.reasons)).toEqual([
      'owner_approval_missing',
      'approver_is_evaluator',
      'exposure_too_short'
    ])
  })

  it('lets only one of two approved candidates take the cohort', () => {
    const first = new Trial().start()
    const other = new Trial({
      ...deployment,
      id: 'deployment-2',
      candidate: { ...deployment.candidate, configuration: configuration('e', 'd') }
    }).approve('limited')
    const { outcome } = other.send({
      type: 'start-limited',
      selection: first.selection,
      evidence: {
        ...qualification,
        verdict: verdictFor(configuration('e', 'd'), { correct: 0.9, cost: 90 })
      }
    })
    expect(outcome).toMatchObject({
      ok: false,
      reasons: [{ code: 'cohort_occupied', subject: 'deployment-1' }]
    })
  })

  it('starts a searched candidate from its holdout result', () => {
    const trial = new Trial({ ...deployment, origin: 'search' }).approve('limited')
    const start = (from: typeof qualification) =>
      trial.send({ type: 'start-limited', selection, evidence: from }).outcome.ok
    expect(start(qualification)).toBe(false)
    expect(start(holdoutQualification)).toBe(true)
  })

  it.each([
    ['another configuration', configuration('e', 'b')],
    ['the candidate itself', CANDIDATE]
  ])('ends without a trial when someone selected %s first', (_, active) => {
    const trial = new Trial().approve('limited')
    const { command } = trial.send({ type: 'start-limited', selection, evidence: qualification })
    const edited = { ...selection, revision: 8, active }
    const step = trial.send({
      type: 'conflict',
      commandId: command?.commandId ?? '',
      selection: edited
    })
    expect(step).toMatchObject({ state: { phase: 'stopped' }, command: null })
  })
})

describe('stopping', () => {
  it('restores the prior definition and handoff policy once after a critical third run', () => {
    const trial = new Trial().start()
    const [first = '', second = '', third = ''] = trial.assignCandidates(3)
    const inFlight = trial.state.assignments
    trial.report(first, { status: 'pending' })
    trial.report(second, { status: 'pending' })
    const failed = trial.event({
      type: 'outcome',
      outcome: outcomeOf(third, trial.at, failure)
    })
    const step = trial.deliver(failed)
    expect(step.command?.next).toEqual({
      ...trial.selection,
      revision: 9,
      active: PRIOR,
      trialDeploymentId: null
    })
    expect(step.state).toMatchObject({
      phase: 'rolling-back',
      exposedRunIds: [first, second, third]
    })
    expect(step.state.reasons).toMatchObject([
      { code: 'critical_regression', subject: 'permissions', evidenceIds: [third, 'ci-report'] },
      { code: 'delivered_changes_remain' }
    ])
    expect(trial.deliver(failed).command).toEqual(step.command)
    expect(trial.assign('fourth')).toBeNull()
    trial.apply(step.command)
    expect(trial.state.phase).toBe('rolled-back')
    expect(trial.state.assignments).toEqual(inFlight)
    expect(trial.assign('task-0', { isStarted: true })).toEqual(inFlight[0])
    expect(trial.deliver(failed).command).toBeNull()
  })

  it('moves a run that never launched to the prior revision, and no other', () => {
    const trial = new Trial().start()
    const [launched = '', reported = '', waiting = ''] = trial.assignCandidates(3)
    trial.report(reported, { status: 'pending' })
    trial.apply(trial.send({ type: 'rollback', actor, selection: trial.selection }).command)
    const again = (runId: string, isStarted: boolean) =>
      trial.assign(runId.replace('-run', ''), { isStarted })
    const problem = (runId: string, configuration: ConfigurationRef) => {
      const stored = trial.state.assignments.find((entry) => entry.runId === runId) ?? null
      const launch = { runId, configuration, isStarted: false }
      return dispatchProblem(launch, stored, trial.state.phase)?.code ?? null
    }
    expect(problem(waiting, CANDIDATE)).toBe('deployment_not_live')
    expect(again(launched, true)).toMatchObject({ arm: 'candidate', configuration: CANDIDATE })
    expect(again(reported, false)).toMatchObject({ arm: 'candidate', configuration: CANDIDATE })
    const moved = again(waiting, false)
    expect(moved).toMatchObject({
      arm: 'excluded',
      configuration: PRIOR,
      reasons: [{ code: 'reassigned_after_stop', subject: configurationDigest(CANDIDATE) }]
    })
    expect(again(waiting, false)).toEqual(moved)
    expect(problem(waiting, CANDIDATE)).toBe('configuration_not_assigned')
    expect(problem(waiting, PRIOR)).toBeNull()
    const first = trial.state.history.find(({ assignment }) => assignment?.runId === waiting)
    expect(first && trial.deliver(first.event).outcome).toMatchObject({
      replayed: true,
      assignment: moved,
      reasons: moved?.reasons
    })
    expect(trial.state.exposedRunIds).toEqual([launched, reported])
    const events = trial.state.history.map(({ event }) => event)
    expect(replayDeployment(deployment, events)).toEqual(trial.state)
  })

  it.each(['assign', 'check'] as const)(
    'ends the trial at the next %s once an approval expired',
    (type) => {
      const expiresAt = START + GRACE
      const trial = new Trial().start({ expiresAt })
      trial.assignCandidates(2)
      const running = trial.state.assignments
      trial.at = expiresAt - 1
      expect(trial.assign('in-time')).not.toBeNull()
      const pinned = trial.state.assignments
      trial.at = expiresAt
      const step = trial.send(
        type === 'check'
          ? { type, ...trial.owner }
          : { type, ...trial.owner, run: run('too-late'), otherTrials: [] }
      )
      expect(step.outcome).toMatchObject({ ok: true, assignment: null })
      expect(step.command?.next).toMatchObject({ active: PRIOR, trialDeploymentId: null })
      expect(codesOf(trial.state.reasons)).toContain('approval_expired')
      expect(trial.state.assignments).toEqual(pinned)
      expect(trial.assign('task-0', { isStarted: true })).toEqual(running[0])
    }
  )

  it('goes on when the approvals were renewed before they expired', () => {
    const trial = new Trial().start({ expiresAt: START + GRACE })
    for (const kind of ['review', 'owner'] as const) {
      trial.send({ type: 'approve', approval: approve('limited', kind, { id: `new-${kind}` }) })
    }
    trial.at = START + GRACE
    expect(trial.assign('task-1')).not.toBeNull()
  })

  it('does not go on under an approval that is older than the evidence', () => {
    const trial = new Trial()
    for (const kind of ['review', 'owner'] as const) {
      const change = { id: `older-${kind}`, grantedAt: START - 11 * GRACE }
      trial.send({ type: 'approve', approval: approve('limited', kind, change) })
    }
    trial.start({ expiresAt: START + GRACE })
    trial.at = START + GRACE
    trial.send({ type: 'check', ...trial.owner })
    expect(codesOf(trial.state.reasons)).toContain('approval_before_evidence')
  })

  it('does not blame the candidate for a baseline failure or an unconfirmed claim', () => {
    const trial = new Trial().start()
    const [candidate = ''] = trial.assignCandidates(3)
    const baseline = trial.state.assignments.find(({ arm }) => arm === 'baseline')
    trial.report(baseline?.runId ?? '', failure)
    trial.report(candidate, { ...failure, evidence: [evidence({ origin: 'worker-claim' })] })
    expect(trial.state.phase).toBe('limited')
  })

  it('stops on a declared rollback trigger that ordinary runs may leave out', () => {
    const trial = new Trial().start()
    const [candidate = ''] = trial.assignCandidates(1)
    trial.report(candidate, { constraints: [{ id: 'reverted', status: 'failed' }] })
    expect(trial.state.reasons[0]).toMatchObject({
      code: 'critical_regression',
      subject: 'reverted'
    })
  })

  it.each([
    ['budget_exceeded', { usage: { ...usage, costMicros: { spent: 1_000_000, remaining: 0 } } }],
    ['usage_unknown', { usage: null }],
    ['usage_unknown', { usage: { ...usage, costMicros: { spent: 5, remaining: null } } }],
    ['provider_drift', { providers: sha('9') }]
  ])('stops before the next assignment: %s', (code, change) => {
    const trial = new Trial().start()
    const step = trial.send({
      type: 'assign',
      ...trial.owner,
      ...change,
      run: run('task-1'),
      otherTrials: []
    })
    expect(step.outcome).toMatchObject({ ok: true, assignment: null, reasons: [{ code }] })
    expect(step.command?.next.trialDeploymentId).toBeNull()
  })

  it('stops when enough required outcomes stay missing, and at the end of the exposure', () => {
    const trial = new Trial().start()
    trial.assignCandidates(3)
    trial.at = START + FOLLOW_UP + GRACE - 1
    expect(trial.send({ type: 'check', ...trial.owner }).command).toBeNull()
    trial.at += 1
    trial.send({ type: 'check', ...trial.owner })
    expect(trial.state.reasons[0]?.code).toBe('required_evidence_missing')

    const idle = new Trial().start()
    idle.at = deployment.exposure.endsAt
    idle.send({ type: 'check', ...idle.owner })
    expect(codesOf(idle.state.reasons)).toEqual(['exposure_ended'])
  })

  it('keeps an edit that someone else made during the trial', () => {
    const trial = new Trial().start()
    const { commandId } = trial.send({ type: 'rollback', actor, selection: trial.selection })
      .command ?? { commandId: '' }
    const theirs = configuration('e', 'f')
    trial.selection = { ...trial.selection, revision: 20, active: theirs }
    const replanned = trial.send({ type: 'conflict', commandId, selection: trial.selection })
    expect(replanned.command).toMatchObject({
      commandId,
      expectedRevision: 20,
      next: { active: theirs, trialDeploymentId: null }
    })
    trial.apply(replanned.command)
    expect(trial.state.phase).toBe('rolled-back')
    expect(codesOf(trial.state.reasons)).toEqual(['manual_rollback', 'selection_edited_elsewhere'])
  })

  it('fences a start command that may still land when the trial is disabled', () => {
    const trial = new Trial().approve('limited')
    const start = trial.send({ type: 'start-limited', selection, evidence: qualification })
    const stop = trial.send({ type: 'disable', actor, selection })
    expect(stop.command?.expectedRevision).toBe(start.command?.expectedRevision)
    trial.selection = start.command?.next ?? trial.selection
    const late = trial.send({
      type: 'conflict',
      commandId: stop.command?.commandId ?? '',
      selection: trial.selection
    })
    expect(late.command?.next).toMatchObject({ active: PRIOR, trialDeploymentId: null })
  })

  it('keeps the fence when a conflict is reported without any other write', () => {
    const trial = new Trial().approve('limited')
    trial.send({ type: 'start-limited', selection, evidence: qualification })
    const stop = trial.send({ type: 'disable', actor, selection })
    const commandId = stop.command?.commandId ?? ''
    expect(trial.send({ type: 'conflict', commandId, selection })).toMatchObject({
      state: { phase: 'rolling-back' },
      outcome: { ok: false, reasons: [{ code: 'selection_unchanged' }] }
    })
  })

  it('counts a quality loss that was only reported after the rollback', () => {
    const trial = new Trial().start()
    trial.assignCandidates(40)
    trial.apply(trial.send({ type: 'rollback', actor, selection: trial.selection }).command)
    trial.at = START + FOLLOW_UP
    for (const { runId, arm } of trial.state.assignments) {
      const value = arm === 'candidate' ? 0 : 1
      trial.report(runId, { measurements: { correct: { value, quality: 'reported' } } })
    }
    const again = openDeployment({ ...deployment, id: 'deployment-2' }, [trial.state])
    expect(again.ok ? [] : codesOf(again.reasons)).toEqual(['candidate_failed_before'])
  })

  it('keeps late outcomes visible and stays rolled back', () => {
    const trial = new Trial().start()
    const [candidate = ''] = trial.assignCandidates(1)
    trial.apply(trial.send({ type: 'rollback', actor, selection: trial.selection }).command)
    trial.at = START + FOLLOW_UP
    const step = trial.report(candidate, { ...failure, status: 'final' })
    expect(step).toMatchObject({
      state: { phase: 'rolled-back', outcomes: [{ isLate: true }] },
      outcome: { ok: true, reasons: [{ code: 'late_outcome' }] },
      command: null
    })
    const again = openDeployment({ ...deployment, id: 'deployment-2' }, [trial.state])
    expect(again.ok ? [] : codesOf(again.reasons)).toEqual(['candidate_failed_before'])
  })

  it('stops when a reviewer withdraws support during the trial', () => {
    const trial = new Trial().start()
    trial.send({
      type: 'approve',
      approval: approve('limited', 'review', { id: 'withdrawn', decision: 'rejected' })
    })
    expect(trial.state).toMatchObject({
      phase: 'rolling-back',
      reasons: [{ code: 'approval_rejected' }]
    })
  })
})

describe('promoting', () => {
  it('promotes a clean trial after the window and restores it by hand later', () => {
    const trial = new Trial().finish()
    const step = trial.promote()
    expect(step.command?.next).toMatchObject({ active: CANDIDATE, trialDeploymentId: null })
    trial.apply(step.command)
    expect(trial.state.phase).toBe('promoted')
    const disabled = trial.send({ type: 'disable', actor, selection: trial.selection })
    expect(disabled.outcome.ok).toBe(false)
    trial.apply(trial.send({ type: 'rollback', actor, selection: trial.selection }).command)
    expect(trial.state.phase).toBe('rolled-back')
    expect(trial.selection.active).toEqual(PRIOR)
  })

  it('explains what blocks a promotion while the trial runs', () => {
    const trial = new Trial().start()
    const [candidate = ''] = trial.assignCandidates(1)
    const status = promotionStatus(trial.state, [], trial.at)
    expect(status).toMatchObject({
      status: 'blocked',
      activeRuns: { candidate: [candidate] },
      arms: { candidate: { tasks: 1, settledTasks: 0 } }
    })
    expect(status?.outstandingFollowUp).toContain(candidate)
    expect(codesOf(status?.reasons ?? []).slice(0, 2)).toEqual([
      'observation_window_open',
      'follow_up_outstanding'
    ])
    expect(trial.promote().outcome.ok).toBe(false)
  })

  it('needs approvals given after the window', () => {
    const trial = new Trial().finish()
    trial.send({ type: 'approve', approval: approve('promotion', 'review') })
    trial.send({ type: 'approve', approval: approve('promotion', 'owner') })
    const { outcome } = trial.send({ type: 'promote', ...trial.owner })
    expect(outcome.ok ? [] : codesOf(outcome.reasons)).toContain('approval_before_evidence')
    expect(trial.state.phase).toBe('limited')
  })

  it('needs approvals given after the last outcome', () => {
    const trial = new Trial().finish().approve('promotion')
    const { runId = '' } = trial.state.assignments[0] ?? {}
    trial.at += 1
    trial.report(runId, { outcomeId: 'correction', supersedes: `${runId}-outcome` })
    const { outcome } = trial.send({ type: 'promote', ...trial.owner })
    expect(outcome.ok ? [] : codesOf(outcome.reasons)).toContain('approval_before_evidence')
  })

  it('needs approvals that are still valid when the promotion is recorded', () => {
    const trial = new Trial().finish()
    trial.approve('promotion', { expiresAt: trial.at + 1 })
    trial.at += 1
    const { outcome } = trial.send({ type: 'promote', ...trial.owner })
    expect(outcome.ok ? [] : codesOf(outcome.reasons)).toContain('approval_expired')
    expect(trial.state).toMatchObject({ phase: 'limited', promotedAt: null })
  })

  it.each(['rollback', 'critical regression'])(
    'stays in service after its approvals expired, until a %s',
    (cause) => {
      const trial = new Trial().finish()
      trial.apply(trial.promote().command)
      trial.at = approve('promotion', 'owner').expiresAt
      const exposure = () =>
        assessExposure({
          ...trial.state,
          killSwitch: false,
          projectOptedOut: false,
          providers: trial.owner.providers,
          cohort: deployment.cohort,
          now: trial.at
        })
      trial.send({ type: 'check', ...trial.owner })
      expect(trial.state.phase).toBe('promoted')
      expect(exposure()).toMatchObject({ allowed: true })
      const candidate = trial.state.assignments.find(({ arm }) => arm === 'candidate')?.runId ?? ''
      const { command } =
        cause === 'rollback'
          ? trial.send({ type: 'rollback', actor, selection: trial.selection })
          : trial.report(candidate, {
              ...failure,
              status: 'final',
              outcomeId: 'correction',
              supersedes: `${candidate}-outcome`
            })
      expect(command?.next.active).toEqual(PRIOR)
      expect(exposure()).toMatchObject({
        allowed: false,
        reasons: [{ code: 'deployment_not_live', subject: 'rolling-back' }]
      })
    }
  )

  it('restores the prior when the window ends without support', () => {
    const trial = new Trial().start()
    trial.assignCandidates(5)
    trial.at = START + FOLLOW_UP
    trial.reportAll()
    trial.at = START + WINDOW
    trial.send({ type: 'check', ...trial.owner })
    expect(trial.state.phase).toBe('rolling-back')
    expect(codesOf(trial.state.reasons)).toEqual(
      expect.arrayContaining(['trial_inconclusive', 'too_few_units', 'quality_not_shown'])
    )
  })

  it('stops on a quality loss that the evidence supports', () => {
    const trial = new Trial().start()
    trial.assignCandidates(40)
    trial.at = START + FOLLOW_UP
    trial.reportAll((arm) =>
      arm === 'candidate'
        ? { measurements: { correct: { value: 0, quality: 'reported' } } }
        : { measurements: { correct: { value: 1, quality: 'reported' } } }
    )
    expect(trial.state.reasons[0]).toMatchObject({ code: 'quality_worse', subject: 'correct' })
  })

  it('accepts a late confirmation after a check already saw a newer selection', () => {
    const trial = new Trial().finish()
    const { command } = trial.promote()
    const edited = { ...selection, active: configuration('e', 'f'), revision: 10 }
    trial.selection = edited
    trial.send({ type: 'check', ...trial.owner })
    const step = trial.send({
      type: 'applied',
      commandId: command?.commandId ?? '',
      selection: command?.next ?? selection
    })
    expect(step.state).toMatchObject({ phase: 'promoted', selection: edited, command: null })
  })

  it('makes an approved route only from a deployment that is promoted now', () => {
    const terms = {
      providers: ['provider-a'],
      mandatoryChecks: ['tests'],
      expiresAt: START + 2 * WINDOW
    }
    const refusal = { ok: false, reasons: [{ code: 'deployment_not_promoted' }] }
    const trial = new Trial().finish()
    const { command } = trial.promote()
    expect(approveRoute(trial.state, terms, null)).toMatchObject(refusal)
    trial.apply(command)
    const made = approveRoute(trial.state, terms, null)
    expect(made).toMatchObject({
      ok: true,
      route: {
        configuration: CANDIDATE,
        cohort: deployment.cohort,
        deploymentId: deployment.id,
        status: 'approved',
        verdict: qualification.verdict,
        observedRuns: trial.state.assignments.filter(({ arm }) => arm === 'candidate').length,
        followUpMs: FOLLOW_UP,
        ...terms
      }
    })
    expect(approveRoute(trial.state, { ...terms, providers: [] }, null)).toMatchObject({
      ok: false,
      reasons: [{ code: 'route_invalid' }]
    })
    const stored = made.ok ? made.route : null
    expect(reopenApprovedRoute(stored, trial.state)).toEqual(made)
    expect(reopenApprovedRoute({ ...stored, configuration: PRIOR }, trial.state)).toMatchObject({
      ok: false,
      reasons: [{ code: 'route_other_deployment' }]
    })
    trial.send({ type: 'rollback', actor, selection: trial.selection })
    expect(approveRoute(trial.state, terms, null)).toMatchObject(refusal)
    expect(reopenApprovedRoute(stored, trial.state)).toMatchObject(refusal)
  })

  it('ends a promotion when its providers change, but not while they are unknown', () => {
    const trial = new Trial().finish()
    trial.apply(trial.promote().command)
    trial.send({ type: 'check', ...trial.owner, providers: null })
    expect(trial.state.phase).toBe('promoted')
    const { command } = trial.send({ type: 'check', ...trial.owner, providers: sha('9') })
    expect(command?.next.active).toEqual(PRIOR)
    expect(codesOf(trial.state.reasons)).toContain('provider_drift')
    trial.apply(command)
    expect(trial.state.phase).toBe('rolled-back')
  })

  it('rolls back a promotion when a failure is confirmed later', () => {
    const trial = new Trial().finish()
    trial.apply(trial.promote().command)
    const candidate = trial.state.assignments.find(({ arm }) => arm === 'candidate')?.runId ?? ''
    const correction = outcomeOf(candidate, trial.at, {
      ...failure,
      status: 'final',
      outcomeId: 'correction',
      supersedes: `${candidate}-outcome`
    })
    const { command } = trial.send({ type: 'outcome', outcome: correction })
    expect(command?.next.active).toEqual(PRIOR)
  })
})

describe('records', () => {
  it('rebuilds the same state from the deployment and its history', () => {
    const trial = new Trial().finish()
    trial.apply(trial.promote().command)
    trial.apply(trial.send({ type: 'rollback', actor, selection: trial.selection }).command)
    const events = trial.state.history.map(({ event }) => event)
    expect(replayDeployment(deployment, events)).toEqual(trial.state)
    expect(replayDeployment(deployment, events.slice(1))).toBeNull()
  })

  it('does not grow with scheduled checks or with records delivered twice', () => {
    const trial = new Trial().start()
    const [candidate = ''] = trial.assignCandidates(1)
    trial.report(candidate, { status: 'pending' })
    const before = trial.state
    const repeated = approve('limited', 'review', { grantedAt: START })
    const again = [
      trial.send({ type: 'check', ...trial.owner }),
      trial.send({ type: 'approve', approval: repeated }),
      trial.report(candidate, { status: 'pending' })
    ]
    expect(again.map(({ outcome }) => outcome.ok)).toEqual([true, true, true])
    expect(trial.state).toBe(before)
  })

  it('refuses a reused event ID, an old selection and an approval of something else', () => {
    const trial = new Trial().start()
    const assign = trial.event({
      type: 'assign',
      ...trial.owner,
      run: run('task-1'),
      otherTrials: []
    })
    trial.deliver(assign)
    const refusal = (event: DeploymentEvent) => {
      const before = trial.state
      const { outcome, state } = trial.deliver(event)
      expect(state).toBe(before)
      return outcome.ok ? [] : codesOf(outcome.reasons)
    }
    expect(refusal({ ...assign, at: assign.at + 1 })).toEqual(['event_conflict'])
    expect(refusal(trial.event({ type: 'check', ...trial.owner, selection }))).toEqual([
      'selection_stale'
    ])
    const other = approve('limited', 'review', { id: 'x', subjectDigest: sha('0') })
    expect(refusal(trial.event({ type: 'approve', approval: other }))).toEqual([
      'approval_other_subject'
    ])
  })

  it('warns the owner of a sample that could not show its margin even without one failure', () => {
    const advisories = (minimumUnitsPerArm: number, tolerance: number) => {
      const metrics = [{ ...QUALITY, tolerance }, COST]
      const opened = openDeployment({ ...deployment, metrics, minimumUnitsPerArm }, [])
      return opened.ok ? opened.advisories : null
    }
    expect(advisories(20, 0.3)).toEqual([])
    expect(advisories(20, 0.1)).toMatchObject([{ code: 'underpowered', subject: 'correct' }])
    expect(advisories(100, 0)).toMatchObject([{ code: 'underpowered', subject: 'correct' }])
  })

  it('refuses contradictory records and a second record for the same candidate', () => {
    const codes = (change: Partial<Deployment>, existing: DeploymentState[] = []) => {
      const opened = openDeployment({ ...deployment, ...change }, existing)
      return opened.ok ? [] : codesOf(opened.reasons)
    }
    expect(codes({ prior: configuration('a', 'e') })).toEqual(['rollback_target_is_not_parent'])
    expect(codes({ cohort: { ...deployment.cohort, risk: 'mixed' } })).toEqual([
      'cohort_not_specific'
    ])
    const anyLoss = { ...QUALITY, tolerance: 1 }
    expect(codes({ metrics: [anyLoss] })).toEqual(['quality_margin_too_wide'])
    expect(codes({ minimumUnitsPerArm: 101 })).toEqual(['exposure_below_minimum_units'])
    expect(
      codes({
        candidate: { ...deployment.candidate, configuration: PRIOR },
        parent: { ...deployment.parent, digest: configurationDigest(PRIOR) }
      })
    ).toEqual(['candidate_unchanged'])
    const { state } = new Trial()
    expect(codes({ id: 'deployment-2' }, [state])).toEqual(['candidate_already_deployed'])
    expect(codes({ salt: 'other' }, [state])).toEqual(['deployment_conflict'])
    expect(openDeployment(deployment, [state])).toMatchObject({ ok: true, replayed: true })
    expect(deploymentDigest({ ...deployment, salt: 'other' })).not.toBe(
      deploymentDigest(deployment)
    )
  })
})
