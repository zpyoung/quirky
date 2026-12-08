import { describe, expect, it } from 'vitest'
import { answerLabelFor } from './needs-you-actions'

describe('answerLabelFor', () => {
  it.each([
    ['approve-reject', 'approve', 'Approved'],
    ['approve-reject', 'yes', 'Approved'],
    ['approve-reject', 'reject', 'Rejected'],
    ['approve-reject', 'no', 'Rejected'],
    ['approve-reject', 'false', 'Rejected'],
    ['allow-deny', 'allow', 'Allowed'],
    ['allow-deny', 'deny', 'Denied'],
    ['allow-deny', 'no', 'Denied']
  ] as const)('labels %s answer %s as %s', (answerShape, optionId, label) => {
    expect(answerLabelFor({ answerShape }, { optionId })).toBe(label)
  })

  it('reads a typed rejection from the text', () => {
    expect(answerLabelFor({ answerShape: 'approve-reject' }, { text: 'No' })).toBe('Rejected')
  })

  it('falls back to the words given when the answer is not a decision', () => {
    expect(answerLabelFor({ answerShape: 'approve-reject' }, { text: 'not yet' })).toBe('not yet')
  })
})
