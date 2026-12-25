import { describe, expect, it } from 'vitest'
import { readCriticAnswer, type CriticReviewSubject } from './loop-critic-answer'
import type { LoopFinding } from './loop-finding'
import type { RubricArtifact } from './rubric-assessment'

const DEFECT = 'return items[0].name'
const FIX = 'return items[0]?.name ?? null'
const NOW = 9_000

const diff = (text: string | null): RubricArtifact[] => [
  { id: 'diff', kind: 'diff', text, unavailable: text === null ? 'too large' : null }
]
const subject = (review: number, digest = `subject-${review}`): CriticReviewSubject => ({
  scope: 'loop',
  objectiveRevision: 1,
  raised: { review, subject: digest, n: review, attempt: 0, builderSession: 1 }
})
const objection = (quote: string, change: Record<string, string> = {}) => ({
  claim: 'It throws on an empty list',
  requirement: 'Handle empty input',
  artifact: 'diff',
  quote,
  ...change
})
const finding = (change: Partial<LoopFinding> = {}): LoopFinding => ({
  ...subject(1),
  id: 'r1-1',
  claim: 'It throws on an empty list',
  requirement: 'Handle empty input',
  artifact: 'diff',
  quote: DEFECT,
  state: 'open',
  closed: null,
  ...change
})

function read(
  answer: unknown,
  {
    text = `before\n${DEFECT}\nafter`,
    findings = [],
    on = subject(2)
  }: { text?: string | null; findings?: LoopFinding[]; on?: CriticReviewSubject } = {}
) {
  return readCriticAnswer({ answer, artifacts: diff(text), findings, subject: on, now: NOW })
}

describe('objections', () => {
  it('keeps one that quotes the work, however the model spaced it', () => {
    expect(read({ objections: [objection('return  items[0].name')] })).toMatchObject({
      result: 'objected',
      raised: [{ id: 'r2-1', state: 'open', quote: DEFECT, raised: { review: 2 } }],
      open: ['r2-1']
    })
  })

  it.each([
    ['words that are not there', objection('return items.at(0).name')],
    ['an artifact it was not given', objection(DEFECT, { artifact: 'brief' })]
  ])('does not take %s as a defect or as a clear review', (_name, invented) => {
    expect(read({ objections: [invented] })).toMatchObject({
      result: 'unknown',
      reason: 'only-unsupported',
      unsupported: [{ claim: 'It throws on an empty list' }]
    })
  })

  it('does not keep the real start of a quote whose end is invented', () => {
    const long = `return [${'item, '.repeat(40)}]`
    expect(read({ objections: [objection(long)] }, { text: long })).toMatchObject({
      result: 'objected'
    })
    expect(read({ objections: [objection(`${long}.name`)] }, { text: long })).toMatchObject({
      result: 'unknown'
    })
  })

  it('shows an invented one beside a real one without holding work back for it', () => {
    const reading = read({ objections: [objection('nowhere in the diff'), objection(DEFECT)] })
    expect(reading).toMatchObject({ result: 'objected', open: ['r2-1'] })
    expect(reading.unsupported).toHaveLength(1)
  })

  it('raises one defect once, and the same defect again keeps its finding', () => {
    expect(read({ objections: [objection(DEFECT), objection(DEFECT)] })).toMatchObject({
      open: ['r2-1']
    })
    expect(read({ objections: [objection(DEFECT)] }, { findings: [finding()] })).toMatchObject({
      raised: [],
      open: ['r1-1']
    })
  })

  it('respects a dismissal, and reopens a defect that came back after its fix', () => {
    const again = { objections: [objection(DEFECT)] }
    expect(read(again, { findings: [finding({ state: 'dismissed' })] })).toMatchObject({
      result: 'clear',
      raised: []
    })
    expect(read(again, { findings: [finding({ state: 'fixed' })] })).toMatchObject({
      result: 'objected',
      open: ['r2-1']
    })
  })

  it('stores no secret a critic repeats in its own words', () => {
    const token = `ghp_${'a'.repeat(36)}`
    const reading = read({ objections: [objection(DEFECT, { claim: `leaks ${token}` })] })
    expect(JSON.stringify(reading)).not.toContain(token)
  })
})

describe('earlier findings', () => {
  const fixed = (change: Record<string, unknown> = {}) => ({
    objections: [],
    earlier: [{ finding: 'r1-1', state: 'fixed', ...change }]
  })
  const findings = [finding()]

  it('closes one whose defect is gone from the work', () => {
    expect(read(fixed(), { findings, text: FIX })).toMatchObject({
      result: 'clear',
      closed: [{ id: 'r1-1', state: 'fixed', closed: { by: { review: 2 }, at: NOW } }],
      open: []
    })
  })

  it('closes one whose text is still there only against other text that shows the fix', () => {
    const text = `if (items.length === 0) {\n  return null\n}\n${DEFECT}`
    const shown = fixed({ artifact: 'diff', quote: 'if (items.length === 0) {' })
    expect(read(shown, { findings, text })).toMatchObject({ result: 'clear' })
    for (const unproven of [
      fixed(),
      fixed({ artifact: 'diff', quote: DEFECT }),
      fixed({ artifact: 'diff', quote: 'if (items === undefined) {' })
    ]) {
      expect(read(unproven, { findings, text })).toMatchObject({ result: 'objected', closed: [] })
    }
  })

  it('stays open over the same work, over work it could not read, and when it goes unmentioned', () => {
    const stillOpen = { result: 'objected', closed: [], open: ['r1-1'] }
    expect(read(fixed(), { findings, text: FIX, on: subject(2, 'subject-1') })).toMatchObject(
      stillOpen
    )
    expect(read(fixed(), { findings, text: null })).toMatchObject(stillOpen)
    expect(read({ objections: [] }, { findings, text: FIX })).toMatchObject(stillOpen)
  })

  it('stays open when the critic calls it fixed and objects to it again', () => {
    const both = { ...fixed({ artifact: 'diff', quote: 'before the change' }) }
    expect(
      read(
        { ...both, objections: [objection(DEFECT)] },
        { findings, text: `before the change\n${DEFECT}` }
      )
    ).toMatchObject({ result: 'objected', closed: [], open: ['r1-1'] })
  })
})

it('reads a missing or broken answer as unknown, never as clear', () => {
  for (const answer of [null, 'looks good', {}, { objections: 'none' }, { objections: [{}] }]) {
    expect(read(answer)).toMatchObject({ result: 'unknown', reason: 'unusable-answer' })
  }
  expect(read({ objections: [] })).toMatchObject({ result: 'clear', open: [] })
})
