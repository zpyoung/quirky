import { describe, expect, it } from 'vitest'
import { finalProseQuestion, presentTerminalProseQuestion } from './agent-prose-question'

const CHOICES = '- A (recommended): Refund only recorded charges.\n- B: Add a reservation method.'
const CHECKS =
  'All 224 backend and 104 frontend tests passed, along with lint, format, and build checks. Nothing was pushed or merged.'

describe('finalProseQuestion', () => {
  it('keeps the ShopScout notification choice waiting after its explanation and closing promise', () => {
    const message = `ShopScout can send native macOS notifications without another account or external notification service.

Which approach do you prefer?

1. **Running server only** — alerts work with the browser closed, provided the server is running.
2. **Background login agent** — alerts also work after you close Terminal. I recommend this for your goal.

Both notify you within a few minutes of a detected hit, without increasing search usage.

I’ll wait for your choice before building, then open one WRK6-2 PR and merge when green.`

    expect(finalProseQuestion(message)).toBe('Which approach do you prefer?')
    expect(
      presentTerminalProseQuestion(
        {
          state: 'done',
          prompt: 'Tell me about a watch',
          agentType: 'codex',
          lastAssistantMessage: message
        },
        5_000
      )
    ).toMatchObject({ state: 'waiting', mainAgent: { state: 'done', stateStartedAt: 5_000 } })
  })

  it.each([
    `Which should I use?\n\n${CHOICES}\n\nI'll wait for your choice.`,
    `Which should I use?\n\n1) Refund recorded charges.\n\n2) Add a reservation method.\n\nBoth keep the existing API.\n\nI will wait for your decision.`,
    `Which should I use?\n${CHOICES}\n\nBoth keep the existing API.\n\nI'm waiting for your selection.\n\n${CHECKS}`
  ])(
    'finds the choice through closing prose only when explicitly awaiting a decision',
    (message) => {
      expect(finalProseQuestion(message)).toBe('Which should I use?')
    }
  )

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
    `Which should I use?\n\n${CHOICES}\n\nBoth keep the existing API.`,
    `Which should I use?\n\n${CHOICES}\n\nI'll wait for your choice.\n\nI chose A and implemented it.`,
    `Which should I use?\n\n${CHOICES}\n\nI chose A and implemented it.\n\nI'll wait for your decision on deployment.`,
    `Which should I use?\n\n${CHOICES}\n\nWe've selected A.\n\nI'll wait for your choice on deployment.`,
    `Which should I use?\n\n${CHOICES}\n\nI went with A.\n\nBoth keep the existing API.\n\nI'll wait for your selection on deployment.`,
    `Which should I use?\n\n- A: Refund recorded charges.\n\nI'll wait for your choice.`,
    `The alternatives are:\n\n${CHOICES}\n\nI'll wait for your choice.`,
    `Which should I use?\n\nI'll wait for your choice.`,
    `Which should I use?\n\n${CHOICES}\n\nI'll wait for your tests to finish.`,
    `Which should I use?\n\n- A: Refund recorded charges.\n\n${CHECKS}`,
    `Is this right? I checked, and it is.\n\n${CHOICES}\n\n${CHECKS}`,
    'Run this:\n\n```sh\nwhat? || echo which?\n```',
    'All checks passed.',
    '???'
  ])('does not revive a resolved or non-prose question: %s', (message) => {
    expect(finalProseQuestion(message)).toBeNull()
  })
})
