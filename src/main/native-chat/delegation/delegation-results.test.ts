import { describe, expect, it } from 'vitest'
import { delegationResultsText, type TaskReport } from './delegation-results'

const report = (over: Partial<TaskReport>): TaskReport => ({
  id: 'review-1',
  kind: 'review',
  name: 'Review: retry',
  state: 'replied',
  activity: null,
  reply: 'Fine.\n\nVerdict: accept',
  failure: null,
  model: 'model-a',
  costUsd: 0.25,
  seconds: 12,
  reviews: null,
  sameModel: false,
  changed: null,
  unproven: false,
  ...over
})
const text = (...tasks: TaskReport[]): string =>
  delegationResultsText('d1', tasks, { conflicts: [], declined: false })

describe('what a lead reads of a delegation', () => {
  it('claims no missing review when every review gave a verdict', () => {
    expect(text(report({}))).not.toContain('Missing reviews')
  })

  it.each([
    ['ran out of time', { state: 'failed', reply: null, failure: 'timed out' }, 'timed out'],
    ['never ran', { state: 'not-started', reply: null }, 'it never ran'],
    ['gave no verdict', { reply: 'Verdict: maybe' }, 'gave no verdict']
  ] as const)('names a review that %s, and how to go on alone', (_name, over, why) => {
    const said = text(report(over))
    expect(said).toContain('Missing reviews:\n- ')
    expect(said).toContain(why)
    expect(said).toContain('Carry on by yourself.')
  })

  it('takes the last verdict of a reply, not one it quotes', () => {
    const quoted = report({ id: 'review-2', name: 'Review: again', reply: 'Verdict: change' })
    const changedItsMind = report({ reply: 'Verdict: change\n…\n**Verdict:** accept' })
    expect(text(changedItsMind, quoted)).toContain(
      'The reviews of the workspace disagree: “Review: retry” would accept it, “Review: again” would change it.'
    )
  })

  it('doesn’t set reviews of different subjects against each other', () => {
    const other = report({ id: 'review-2', reviews: 'edit-1', reply: 'Verdict: change' })
    expect(text(report({}), other)).not.toContain('disagree')
  })

  it('says when the reviewer shares the model of the implementation', () => {
    expect(text(report({ sameModel: true }))).toContain('with the same model as the implementation')
  })
})
