import { describe, expect, it } from 'vitest'
import { proposeShadowAction } from './shadow-ranking'
import {
  ALTERNATION,
  check,
  freezeAt,
  recordingOf,
  SUBJECT,
  trajectoryEvent,
  turnEnd
} from './shadow-recording.test-fixture'
import { SHADOW_EVENT_LIMIT } from './shadow-snapshot'

const deliveries = [check('unit-1', 2, 'failed'), turnEnd('turn-end', 3)]
const base = freezeAt(recordingOf(deliveries))

function refusalOf(value: unknown, withheld: string[] = []) {
  const result = proposeShadowAction(value, { withheld: new Set(withheld) })
  return result.status === 'refused' ? result.reason : result.status
}

const withInput = (name: string, value: unknown, position = 10) => ({
  ...base,
  inputs: { ...base.inputs, [name]: { position, value } }
})
const withEvent = (delivery: object) => ({
  ...base,
  prefix: { ...base.prefix, deliveries: [...deliveries, delivery] }
})
const withFinding = (finding: unknown, events: string[] = []) =>
  withInput('findings', [{ finding, events }])

describe('the as-of boundary', () => {
  it('accepts the snapshot the refused ones are made from', () => {
    expect(refusalOf(base)).toBe('proposed')
    expect(refusalOf(withFinding(ALTERNATION, ['unit-1']))).toBe('proposed')
  })

  it.each([
    ['an event', withEvent(check('unit-2', 21, 'passed', { observedAt: { unknown: 'no_clock' } }))],
    [
      'an event stamped with an earlier position',
      withEvent({ ...check('unit-2', 25, 'passed'), position: 5 })
    ],
    ['an input', withInput('cooldowns', [], 21)],
    ['evidence the prefix lacks', withFinding(ALTERNATION, ['unit-2'])],
    [
      'a finding about a later iteration',
      withFinding({
        ...ALTERNATION,
        evidence: { ...ALTERNATION.evidence, attempts: [{ n: 5, attempt: 2 }] }
      })
    ]
  ])('refuses %s from after the as-of point', (_name, value) => {
    expect(refusalOf(value)).toBe('after_as_of')
  })

  it.each([
    [
      'reasoning beside a finding',
      withInput('findings', [{ finding: ALTERNATION, events: [], reasoning: 'x' }])
    ],
    ['reasoning in a finding', withFinding({ ...ALTERNATION, reasoning: 'I think' })],
    ['a label at the top', { ...base, label: 'solved' }],
    ['a label as an input', withInput('expected', 'pass')],
    [
      'a label that the prototype would hide',
      withInput('capabilities', JSON.parse('{"__proto__":{"label":"solved"}}'))
    ],
    ['a path as an ID', { ...base, subject: { ...SUBJECT, session: '/Users/me/chat' } }],
    [
      'text as a wait',
      withInput('waits', [{ id: 'w', kind: 'waiting for Sam', until: null, events: [] }])
    ],
    [
      'an oversized iteration list',
      withFinding({
        ...ALTERNATION,
        evidence: {
          ...ALTERNATION.evidence,
          attempts: Array.from({ length: 300 }, () => ({ n: 1, attempt: 1 }))
        }
      })
    ]
  ])('refuses %s', (_name, value) => {
    expect(refusalOf(value)).toBe('malformed_input')
  })

  it('refuses reasoning inside an event', () => {
    const { event } = check('unit-2', 4, 'failed')
    expect(refusalOf(withEvent({ position: 4, event: { ...event, reasoning: 'x' } }))).toBe(
      'unreadable_event'
    )
  })

  it('refuses holdout examples, withheld IDs and the attempt itself', () => {
    const card = {
      id: 'card-1',
      project: SUBJECT.project,
      sources: [],
      attempt: { host: SUBJECT.host, session: 's', run: 'run-0', attempt: 'a' },
      partition: 'live',
      action: 'fresh_context',
      applicability: 'applicable',
      coverage: 'complete',
      successes: 1,
      trials: 1,
      contradicting: []
    }
    const retrieve = (changes: object) =>
      withInput('retrieval', { status: 'cards', cards: [{ ...card, ...changes }] })
    expect(refusalOf(retrieve({}))).toBe('proposed')
    expect(refusalOf(retrieve({ project: 'project-2' }))).toBe('foreign_scope')
    expect(refusalOf(retrieve({ partition: 'holdout' }))).toBe('malformed_input')
    expect(refusalOf(retrieve({}), ['run-0'])).toBe('withheld_reference')
    expect(refusalOf(base, ['unit'])).toBe('withheld_reference')
    expect(
      refusalOf(
        retrieve({ attempt: { ...card.attempt, run: SUBJECT.run, attempt: SUBJECT.attempt } })
      )
    ).toBe('own_attempt_retrieved')
  })

  it('refuses events of another run', () => {
    const { event, position } = turnEnd('foreign', 5)
    const foreign = { ...event, scope: { ...event.scope, run: 'run-2' } }
    expect(refusalOf(withEvent({ position, event: foreign }))).toBe('foreign_scope')
  })

  it('refuses iterations nobody can place', () => {
    const value = { ...withFinding(ALTERNATION), subject: { ...SUBJECT, iteration: null } }
    expect(refusalOf(value)).toBe('unplaced_evidence')
  })

  it('refuses too many events without reading them', () => {
    const unread = Array.from({ length: SHADOW_EVENT_LIMIT + 1 }, () => ({
      get position() {
        throw new Error('read')
      }
    }))
    expect(refusalOf({ ...base, prefix: { deliveries: unread, omitted: 0 } })).toBe('too_large')
  })
})

it('keeps the newest events of a long run and says how many it left out', () => {
  const long = Array.from({ length: SHADOW_EVENT_LIMIT + 5 }, (_, index) =>
    trajectoryEvent(
      `edit-${index}`,
      index + 1,
      {
        type: 'edit',
        file: 'file-1',
        change: 'modified',
        addedLines: 1,
        removedLines: 0
      },
      { observedAt: { unknown: 'not_reported' } }
    )
  )
  const snapshot = freezeAt(recordingOf(long), SHADOW_EVENT_LIMIT + 5)
  expect(snapshot.prefix.omitted).toBe(5)
  expect(snapshot.prefix.deliveries[0].event.id).toBe('edit-5')
  expect(proposeShadowAction(snapshot, { withheld: new Set() })).toMatchObject({
    proposal: { proposed: 'abstain', coverage: { gaps: ['omitted_events'] } }
  })
})
