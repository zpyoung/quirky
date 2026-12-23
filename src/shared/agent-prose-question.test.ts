import { describe, expect, it } from 'vitest'
import { finalProseQuestion } from './agent-prose-question'

const CHOICES = '- A (recommended): Refund only recorded charges.\n- B: Add a reservation method.'
const CHECKS =
  'All 224 backend and 104 frontend tests passed, along with lint, format, and build checks. Nothing was pushed or merged.'

describe('finalProseQuestion', () => {
  it.each([
    `I found a gap in the approved plan and paused before pushing.\n\nWhich should I use?\n\n${CHOICES}\n\n${CHECKS}`,
    `Which should I use?\n\n${CHOICES}`,
    `Which should I use?\n${CHOICES}\n\n${CHECKS}`,
    'Which should I use?\n\n1) Refund recorded charges.\n\n2) Add a reservation method.'
  ])('keeps a final choice visible before its options and check results', (message) => {
    expect(finalProseQuestion(message)).toBe('Which should I use?')
  })

  it.each([
    `Which should I use?\n\n${CHOICES}\n\nI chose A and implemented it.`,
    `Which should I use?\n\n${CHOICES}\n\nI chose A.\n\n${CHECKS}`,
    `Which should I use?\n\n- A: Refund recorded charges.\n\n${CHECKS}`,
    `Is this right? I checked, and it is.\n\n${CHOICES}\n\n${CHECKS}`,
    'Run this:\n\n```sh\nwhat? || echo which?\n```',
    'All checks passed.',
    '???'
  ])('does not revive a resolved or non-prose question: %s', (message) => {
    expect(finalProseQuestion(message)).toBeNull()
  })
})
