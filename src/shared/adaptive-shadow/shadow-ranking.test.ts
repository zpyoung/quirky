import { describe, expect, it } from 'vitest'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { proposeShadowAction, type ShadowProposal } from './shadow-ranking'
import type { ShadowRecording } from './shadow-recording'
import {
  ALTERNATION,
  check,
  freezeAt,
  recordingOf,
  remaining,
  SUBJECT,
  timeOf,
  trajectoryEvent,
  turnEnd,
  usage,
  userAction
} from './shadow-recording.test-fixture'
import type { ShadowAction } from './shadow-actions'

const failedTurn = [
  usage('request-1', 1, { micros: '4000' }),
  check('unit-1', 2, 'failed'),
  turnEnd('turn-end', 3)
]
const alternating = [{ finding: ALTERNATION, events: ['unit-1'] }]

function propose(recording: ShadowRecording, position?: number): ShadowProposal {
  const result = proposeShadowAction(freezeAt(recording, position), { withheld: new Set() })
  if (result.status !== 'proposed') {
    throw new Error(`Refused: ${result.reason} at ${result.path}`)
  }
  return result.proposal
}

const eligible = ({ ranking }: ShadowProposal) =>
  ranking.filter((option) => option.eligible).map(({ action }) => action)

function optionOf({ ranking }: ShadowProposal, action: ShadowAction) {
  const option = ranking.find((entry) => entry.action === action)
  if (!option) {
    throw new Error(`${action} isn't ranked`)
  }
  return option
}

const vetoesOf = (proposal: ShadowProposal, action: ShadowAction) =>
  optionOf(proposal, action).vetoes.map(({ code }) => code)

describe('one prefix with different futures', () => {
  const recovered = [check('unit-2', 21, 'passed'), turnEnd('turn-end-2', 22)]
  const steered = [userAction('steer-1', 21, 'steer'), { ...check('unit-1', 22, 'passed') }]

  it.each([
    ['alternating approaches', { findings: alternating }],
    ['user steering', { steering: [{ id: 'note-1', kind: 'steer', events: [] }] }],
    ['an external wait', { waits: [{ id: 'ci-1', kind: 'ci', until: null, events: [] }] }],
    ['an exhausted budget', { findings: alternating, budget: remaining({ tokens: 0 }) }]
  ])('gives the same proposal for %s', (_name, inputs) => {
    const past = recordingOf(failedTurn, inputs)
    const futures = [recovered, steered].map((deliveries) => ({
      ...past,
      deliveries: [...deliveries, ...past.deliveries],
      inputs: [
        { name: 'findings' as const, position: 21, value: [] },
        { name: 'budget' as const, position: 22, value: remaining({ tokens: 9 }) },
        ...past.inputs
      ]
    }))
    const [first, second] = futures.map((recording) => propose(recording))
    expect(first).toEqual(propose(past))
    expect(second).toEqual(first)
  })

  it('gives the same proposal when events are delivered again', () => {
    const [request, failure, end] = failedTurn
    const again = { ...failure, position: 9 }
    expect(propose(recordingOf([end, again, request, failure]))).toEqual(
      propose(recordingOf(failedTurn))
    )
  })
})

describe('the acceptance situations', () => {
  it('breaks an alternation with a review, not with another change of approach', () => {
    const proposal = propose(recordingOf(failedTurn, { findings: alternating }))
    expect(proposal).toMatchObject({
      proposed: 'independent_review',
      reason: 'alternation',
      confidence: 'high',
      fallback: 'fresh_context',
      coverage: { status: 'complete' }
    })
    expect(proposal.evidence).toContainEqual({ kind: 'event', id: 'unit-1' })
    expect(eligible(proposal)).toEqual([
      'independent_review',
      'fresh_context',
      'change_approach',
      'escalate',
      'abstain',
      'continue'
    ])
  })

  it("doesn't let a tapering measure decide over a stall", () => {
    const tapering = { ...ALTERNATION, signal: 'diminishing-returns', clearedBy: ['larger-gain'] }
    const weaker = { ...ALTERNATION, confidence: 'medium' }
    const findings = [tapering, weaker].map((finding) => ({ finding, events: [] }))
    const proposal = propose(recordingOf(failedTurn, { findings }))
    expect(proposal).toMatchObject({
      proposed: 'independent_review',
      reason: 'alternation',
      confidence: 'medium'
    })
    expect(vetoesOf(proposal, 'fresh_context')).toEqual(['needs_high_confidence'])
  })

  it('climbs the ladder while a step cools down, and returns when it has', () => {
    const cooldowns = [
      { action: 'independent_review', until: timeOf(30) },
      { action: 'fresh_context', until: { unknown: 'not_reported' } },
      { action: 'change_approach', until: timeOf(19) }
    ]
    const proposal = propose(recordingOf(failedTurn, { findings: alternating, cooldowns }))
    expect(proposal.proposed).toBe('change_approach')
    expect(vetoesOf(proposal, 'fresh_context')).toEqual(['cooldown'])
  })

  it('follows a steer the host missed until a turn has settled', () => {
    const recording = recordingOf([...failedTurn, userAction('steer-1', 5, 'steer')], {
      findings: alternating
    })
    const proposal = propose(recording)
    expect(proposal).toMatchObject({
      proposed: 'continue',
      reason: 'user_steering',
      evidence: [{ kind: 'event', id: 'steer-1' }]
    })
    expect(vetoesOf(proposal, 'independent_review')).toContain('user_steering')
    const settled = {
      ...recording,
      deliveries: [...recording.deliveries, turnEnd('turn-end-2', 6)]
    }
    expect(propose(settled).proposed).toBe('independent_review')
  })

  it('keeps a steer that cut its turn short until a later turn followed it', () => {
    const cutShort = trajectoryEvent('cut-short', 6, {
      type: 'settlement',
      target: 'turn',
      outcome: 'interruption'
    })
    const deliveries = [...failedTurn, userAction('steer-1', 5, 'steer'), cutShort]
    expect(propose(recordingOf(deliveries, { findings: alternating })).reason).toBe('user_steering')
    expect(
      propose(recordingOf([...deliveries, turnEnd('followed', 7)], { findings: alternating }))
        .reason
    ).toBe('alternation')
  })

  it('keeps the order of events when an old one is revised', () => {
    const steered = [...failedTurn, userAction('steer-1', 5, 'steer')]
    const stopped = [
      ...failedTurn,
      userAction('answer-1', 4, 'answer'),
      userAction('stop-1', 5, 'stop')
    ]
    const revised = (delivery: ShadowRecording['deliveries'][number]) => ({
      position: 8,
      event: { ...delivery.event, revision: 2 }
    })
    expect(
      propose(recordingOf([...steered, revised(turnEnd('turn-end', 3))], { findings: alternating }))
        .reason
    ).toBe('user_steering')
    expect(
      propose(
        recordingOf([...stopped, revised(userAction('answer-1', 4, 'answer'))], {
          findings: alternating
        })
      ).reason
    ).toBe('user_stopped')
  })

  it('keeps a stop in force until the user or a new turn resumes', () => {
    const stopped = recordingOf(
      [...failedTurn, userAction('stop-1', 5, 'stop'), turnEnd('end', 6)],
      {
        findings: alternating
      }
    )
    expect(propose(stopped)).toMatchObject({
      proposed: 'abstain',
      reason: 'user_stopped',
      fallback: 'owning_engine'
    })
    expect(eligible(propose(stopped))).toEqual(['abstain'])
    const then = (delivery: ShadowRecording['deliveries'][number]) =>
      propose({ ...stopped, deliveries: [...stopped.deliveries, delivery] }).proposed
    const answer = userAction('answer-1', 7, 'answer')
    const unnamed = { ...answer.event, actor: { kind: 'unknown' as const, id: null } }
    expect(then({ position: 7, event: unnamed })).toBe('abstain')
    expect(then(userAction('deny-1', 7, 'deny'))).toBe('abstain')
    expect(then(answer)).toBe('independent_review')
  })

  it('lifts a stop when a new turn shows work, without any usage', () => {
    const end = trajectoryEvent('end-1', 7, {
      type: 'settlement',
      target: 'turn',
      outcome: 'cancellation'
    }).event
    const call = trajectoryEvent('call-1', 7, {
      type: 'tool',
      call: 'call-1',
      name: 'shell',
      phase: 'started',
      retryOf: null
    }).event
    const reasonAfter = (
      event: TrajectoryEvent,
      turn: TrajectoryEvent['scope']['turn'],
      stopTurn: TrajectoryEvent['scope']['turn'] = 'turn-2'
    ) => {
      const stop = userAction('stop-1', 5, 'stop')
      return propose(
        recordingOf(
          [
            ...failedTurn,
            { ...stop, event: { ...stop.event, scope: { ...stop.event.scope, turn: stopTurn } } },
            { position: 7, event: { ...event, scope: { ...event.scope, turn } } }
          ],
          { findings: alternating }
        )
      ).reason
    }
    expect(reasonAfter(call, 'turn-3')).toBe('alternation')
    expect(reasonAfter(end, 'turn-3')).toBe('alternation')
    for (const seen of ['turn-1', 'turn-2']) {
      expect(reasonAfter(call, seen)).toBe('user_stopped')
      expect(reasonAfter(end, seen)).toBe('user_stopped')
    }
    expect(reasonAfter(call, 'turn-3', { unknown: 'not_reported' })).toBe('user_stopped')
    expect(reasonAfter(call, { unknown: 'not_reported' })).toBe('user_stopped')
    const byChild = { ...call, actor: { kind: 'subagent' as const, id: 'child-1' } }
    expect(reasonAfter(byChild, 'turn-3')).toBe('user_stopped')
  })

  it('stops when the run ended in another attempt', () => {
    const { position, event } = trajectoryEvent('run-end', 5, {
      type: 'settlement',
      target: 'run',
      outcome: 'success'
    })
    const elsewhere = { ...event, scope: { ...event.scope, attempt: 'attempt-2' } }
    expect(
      propose(
        recordingOf([...failedTurn, { position, event: elsewhere }], { findings: alternating })
      )
    ).toMatchObject({ proposed: 'abstain', reason: 'attempt_settled' })
  })

  it('waits for pending work, and stops waiting after its deadline', () => {
    const waitUntil = (until: string) => ({
      findings: alternating,
      waits: [{ id: 'ci-1', kind: 'ci', until, events: [] }]
    })
    const waiting = propose(recordingOf(failedTurn, waitUntil(timeOf(60))))
    expect(waiting).toMatchObject({ proposed: 'wait', reason: 'active_wait' })
    expect(eligible(waiting)).toEqual(['wait', 'continue', 'abstain'])
    expect(propose(recordingOf(failedTurn, waitUntil(timeOf(20)))).proposed).toBe(
      'independent_review'
    )
  })

  it('finds a pending check and a parked task itself when the host lists no waits', () => {
    const parked = trajectoryEvent('parked', 5, { type: 'task', phase: 'parked', task: 'ci' })
    const woken = trajectoryEvent('woken', 6, { type: 'task', phase: 'woken', task: 'ci' })
    const waits = { waits: undefined, findings: alternating }
    expect(propose(recordingOf([check('unit-1', 2, 'pending')], waits)).proposed).toBe('wait')
    expect(propose(recordingOf([...failedTurn, parked], waits)).proposed).toBe('wait')
    const unsure = propose(recordingOf([...failedTurn, parked, woken], waits))
    expect(unsure.proposed).toBe('abstain')
    expect(vetoesOf(unsure, 'independent_review')).toEqual(['waits_unknown'])
  })

  it('waits for work parked after the host listed its waits', () => {
    const parked = trajectoryEvent('parked', 12, { type: 'task', phase: 'parked', task: 'ci' })
    expect(propose(recordingOf([...failedTurn, parked], { findings: alternating }))).toMatchObject({
      proposed: 'wait',
      evidence: [{ kind: 'event', id: 'parked' }]
    })
  })

  it('escalates on an exhausted budget and lets nothing that spends through', () => {
    const budget = remaining({ costMicros: -200, resets: 3 })
    const proposal = propose(recordingOf(failedTurn, { findings: alternating, budget }))
    expect(proposal).toMatchObject({ proposed: 'escalate', reason: 'budget_exhausted' })
    expect(eligible(proposal)).toEqual(['escalate', 'abstain'])
  })
})

describe('evidence', () => {
  it('continues when nothing is wrong, and abstains when nobody looked', () => {
    expect(propose(recordingOf(failedTurn))).toMatchObject({
      proposed: 'continue',
      reason: 'no_stall_finding'
    })
    expect(propose(recordingOf(failedTurn, { findings: undefined }))).toMatchObject({
      proposed: 'abstain',
      reason: 'inadequate_evidence',
      coverage: { status: 'unknown' }
    })
  })

  it('sets a finding aside when a steer or a new pass came after it', () => {
    const steered = [...failedTurn, userAction('steer-1', 12, 'steer'), turnEnd('turn-end-2', 13)]
    const passed = [...failedTurn, check('unit-2', 12, 'passed')]
    expect(propose(recordingOf(steered, { findings: alternating }))).toMatchObject({
      proposed: 'continue',
      setAside: [{ reason: 'cleared_by_steering' }]
    })
    expect(propose(recordingOf(passed, { findings: alternating }))).toMatchObject({
      proposed: 'continue',
      setAside: [{ reason: 'cleared_by_check' }]
    })
  })

  it('keeps a finding when the pass was only claimed or failed again', () => {
    const claimed = check('unit-2', 12, 'passed', { actor: { kind: 'agent', id: null } })
    const flaky = [check('unit-2', 12, 'passed'), check('unit-3', 13, 'failed')]
    for (const later of [[claimed], flaky]) {
      expect(
        propose(recordingOf([...failedTurn, ...later], { findings: alternating }))
      ).toMatchObject({ reason: 'alternation', setAside: [] })
    }
  })

  it('clears a regression, but not a stall, when a check that had passed passes again', () => {
    const flapping = [
      check('unit-1', 1, 'failed'),
      check('unit-2', 2, 'passed'),
      check('unit-3', 3, 'failed'),
      check('unit-4', 12, 'passed')
    ]
    const regression = {
      ...ALTERNATION,
      signal: 'regression',
      clearedBy: ['recovery', 'restore']
    }
    const proposeFor = (finding: unknown) =>
      propose(recordingOf(flapping, { findings: [{ finding, events: [] }] }))
    expect(proposeFor(ALTERNATION)).toMatchObject({ reason: 'alternation', setAside: [] })
    expect(proposeFor(regression)).toMatchObject({
      proposed: 'continue',
      setAside: [{ reason: 'cleared_by_check' }]
    })
  })

  it('says when events themselves report missing parts', () => {
    const partial = check('unit-2', 5, 'failed', {
      coverage: { status: 'partial', missing: ['evidence'] }
    })
    expect(propose(recordingOf([...failedTurn, partial])).coverage).toMatchObject({
      status: 'partial',
      partialEvents: 1,
      gaps: []
    })
  })

  it.each([
    ['other_objective', { objectiveRevision: 'goal-1' }],
    ['other_queue_item', { queueItemId: 'item-9' }]
  ])('sets a finding aside for %s', (reason, scope) => {
    const finding = { ...ALTERNATION, scope: { ...ALTERNATION.scope, ...scope } }
    const proposal = propose(recordingOf(failedTurn, { findings: [{ finding, events: [] }] }))
    expect(proposal).toMatchObject({ proposed: 'continue', setAside: [{ reason }] })
  })

  it('proposes no reset when events were lost or nobody counted them', () => {
    for (const losses of [{ count: 2 }, undefined]) {
      const proposal = propose(recordingOf(failedTurn, { findings: alternating, losses }))
      expect(proposal).toMatchObject({ proposed: 'independent_review', confidence: 'medium' })
      expect(vetoesOf(proposal, 'fresh_context')).toEqual(['needs_high_confidence'])
    }
  })

  it('abstains on a weak finding and on one ID with two contents', () => {
    const finding = { ...ALTERNATION, confidence: 'medium' }
    const conflicting = [...failedTurn, check('unit-1', 7, 'passed')]
    const proposal = propose(recordingOf(conflicting, { findings: [{ finding, events: [] }] }))
    expect(proposal).toMatchObject({
      proposed: 'abstain',
      confidence: 'low',
      coverage: { status: 'partial', gaps: ['conflicting_events'] }
    })
  })

  it('restores only a verified checkpoint of this objective', () => {
    const regression = {
      ...ALTERNATION,
      signal: 'regression',
      clearedBy: ['recovery', 'restore']
    }
    const withCheckpoint = (checkpoint: unknown) =>
      propose(
        recordingOf(failedTurn, { findings: [{ finding: regression, events: [] }], checkpoint })
      )
    const best = { id: 'save-3', objectiveRevision: 'goal-2', verified: true, events: [] }
    expect(withCheckpoint(best)).toMatchObject({
      proposed: 'checkpoint_recovery',
      fallback: 'change_approach'
    })
    expect(withCheckpoint({ ...best, verified: { unknown: 'not_checked' } }).proposed).toBe(
      'change_approach'
    )
    expect(
      vetoesOf(withCheckpoint({ ...best, objectiveRevision: 'goal-1' }), 'checkpoint_recovery')
    ).toEqual(['checkpoint_other_objective'])
  })

  it('keeps host vetoes apart and treats an unlisted capability as unknown', () => {
    const capabilities = {
      independent_review: {
        supported: true,
        vetoes: ['protected_path'],
        estimate: { unknown: 'not_reported' }
      },
      fresh_context: { supported: false, vetoes: [], estimate: { unknown: 'not_reported' } }
    }
    const proposal = propose(recordingOf(failedTurn, { findings: alternating, capabilities }))
    expect(proposal.proposed).toBe('escalate')
    expect(optionOf(proposal, 'independent_review').vetoes).toEqual([
      { source: 'host', code: 'protected_path' }
    ])
    expect(vetoesOf(proposal, 'fresh_context')).toEqual(['unsupported'])
    expect(vetoesOf(proposal, 'change_approach')).toEqual(['capability_unknown'])
  })
})

describe('cost', () => {
  it('adds up the last settled turn and leaves the rest unknown', () => {
    const later = usage('request-3', 4, { micros: '9' })
    const deliveries = [...failedTurn, usage('request-2', 5, { micros: '500' }), later]
    const proposal = propose(recordingOf(deliveries))
    expect(optionOf(proposal, 'continue').cost).toEqual({
      tokens: 3000,
      money: { currency: 'USD', micros: 4509 },
      basis: 'last_turn'
    })
    expect(optionOf(proposal, 'independent_review').cost).toEqual({
      tokens: { unknown: 'not_reported' },
      money: { unknown: 'not_reported' },
      basis: 'none'
    })
  })

  it('keeps an unpriced request unknown, never zero', () => {
    const deliveries = [...failedTurn, usage('request-2', 5, null)]
    expect(optionOf(propose(recordingOf(deliveries)), 'continue').cost).toMatchObject({
      tokens: 2000,
      money: { unknown: 'pricing_unknown' }
    })
  })

  it.each([
    [
      'a child agent worked in the turn',
      [trajectoryEvent('child', 2, { type: 'child', phase: 'started', child: { unknown: 'x' } })],
      {}
    ],
    ['nobody counted lost events', [], { losses: undefined }]
  ])('is unknown when %s', (_name, more, inputs) => {
    const proposal = propose(
      recordingOf([...failedTurn.filter(({ position }) => position !== 2), ...more], inputs)
    )
    expect(optionOf(proposal, 'continue').cost).toMatchObject({
      tokens: { unknown: expect.any(String) },
      money: { unknown: expect.any(String) }
    })
  })

  it('vetoes a step that costs more than what is left', () => {
    const proposal = propose(
      recordingOf(failedTurn, { findings: alternating, budget: remaining({ tokens: 999 }) })
    )
    expect(vetoesOf(proposal, 'continue')).toEqual(['exceeds_budget'])
    expect(proposal.proposed).toBe('independent_review')
  })
})

describe('retrieval, retention and guidance', () => {
  const card = {
    id: 'card-1',
    project: SUBJECT.project,
    sources: ['old-check'],
    attempt: { host: SUBJECT.host, session: 'session-0', run: 'run-0', attempt: 'attempt-0' },
    partition: 'live',
    action: 'change_approach',
    applicability: 'applicable',
    coverage: 'complete',
    successes: 3,
    trials: 4,
    contradicting: ['old-failure']
  }
  const withCard = (changes: Record<string, unknown>) =>
    propose(
      recordingOf(failedTurn, {
        findings: alternating,
        retrieval: { status: 'cards', cards: [{ ...card, ...changes }] }
      })
    )

  it('moves a step up only for an applicable card that mostly worked', () => {
    const supported = withCard({})
    expect(supported.proposed).toBe('change_approach')
    expect(supported.evidence).toContainEqual({ kind: 'retrieval', id: 'card-1' })
    for (const weak of [{ successes: 2 }, { trials: { unknown: 'x' } }, { coverage: 'partial' }]) {
      expect(withCard(weak).proposed).toBe('independent_review')
    }
    const failures = { ...card, id: 'card-2', successes: 0 }
    const retrieval = { status: 'cards', cards: [card, failures] }
    expect(propose(recordingOf(failedTurn, { findings: alternating, retrieval })).proposed).toBe(
      'independent_review'
    )
  })

  it('takes the handoff cost from retention advice, which starts nothing by itself', () => {
    const retention = {
      id: 'advice-1',
      version: 1,
      suggestion: 'fresh_handoff',
      projected: { tokens: 5000, money: { unknown: 'not_priced' } },
      events: []
    }
    expect(propose(recordingOf(failedTurn, { retention })).proposed).toBe('continue')
    const proposal = propose(recordingOf(failedTurn, { retention, findings: alternating }))
    expect(proposal.ranking[0]).toMatchObject({
      action: 'fresh_context',
      cost: { tokens: 5000, basis: 'retention_projection' }
    })
  })

  it("doesn't advise twice for one finding", () => {
    const guidance = {
      id: 'advice-key',
      objectiveRevision: 'goal-2',
      attempt: SUBJECT.attempt,
      signal: 'alternation',
      ruleVersion: '1',
      evidenceRevision: '1',
      delivered: true,
      suppressed: []
    }
    const vetoesFor = (changes: Record<string, unknown>) =>
      vetoesOf(
        propose(
          recordingOf(failedTurn, {
            findings: alternating,
            guidance: [{ ...guidance, ...changes }]
          })
        ),
        'change_approach'
      )
    expect(vetoesFor({})).toEqual(['already_advised'])
    expect(vetoesFor({ delivered: { unknown: 'not_reported' } })).toEqual(['advice_unknown'])
    expect(vetoesFor({ objectiveRevision: 'goal-1' })).toEqual([])
  })
})
