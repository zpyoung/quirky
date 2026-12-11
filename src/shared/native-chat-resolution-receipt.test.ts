import { describe, expect, it } from 'vitest'
import type { AgentJournalQuestionItem } from './agent-session-journal-types'
import {
  nativeChatApprovalSubject,
  nativeChatReceiptChoices
} from './native-chat-resolution-receipt'

const options = [
  { id: 'library', label: 'Library only' },
  { id: 'picker', label: 'Library and picker' },
  { id: 'all', label: 'Everything' }
]

function question(resolution: Partial<AgentJournalQuestionItem['resolution']>) {
  return {
    kind: 'question',
    question: 'What should unified skills mean?',
    options,
    freeTextQuestionId: 'q1',
    resolution: {
      state: 'resolved',
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: 1,
      ...resolution
    }
  } satisfies AgentJournalQuestionItem
}

const marks = (body: AgentJournalQuestionItem) =>
  nativeChatReceiptChoices(body).map((choice) =>
    choice.options.map((option) => `${option.number}${option.selected ? '✓' : ''}`).join(' ')
  )

describe('nativeChatReceiptChoices', () => {
  it('numbers every option and checks the structured pick (SC-14)', () => {
    const body = question({
      selectedOptionId: 'picker',
      answers: [{ questionId: 'q1', optionIds: ['picker'] }]
    })
    expect(marks(body)).toEqual(['1 2✓ 3'])
    expect(nativeChatReceiptChoices(body)[0]).toMatchObject({ other: null, unreadable: false })
  })

  it('reads the packed answer an older host recorded', () => {
    expect(marks(question({ selectedOptionId: 'all' }))).toEqual(['1 2 3✓'])
  })

  it('checks every pick of a multi-select and keeps typed text beside them', () => {
    const body = question({
      answers: [{ questionId: 'q1', optionIds: ['library', 'all'], other: 'and docs' }]
    })
    expect(marks(body)).toEqual(['1✓ 2 3✓'])
    expect(nativeChatReceiptChoices(body)[0]?.other).toBe('and docs')
  })

  it('marks nothing on a cancelled prompt rather than implying an answer', () => {
    const body = question({ state: 'cancelled', selectedOptionId: null, resolvedAt: null })
    expect(marks(body)).toEqual(['1 2 3'])
    expect(nativeChatReceiptChoices(body)[0]?.unreadable).toBe(false)
  })

  it('flags an answer naming an option the prompt never offered', () => {
    const body = question({ answers: [{ questionId: 'q1', optionIds: ['gone'] }] })
    expect(nativeChatReceiptChoices(body)[0]?.unreadable).toBe(true)
  })
})

describe('nativeChatApprovalSubject', () => {
  const approval = { title: 'Allow Bash?', displayName: 'Bash', description: 'Write a file' }

  it('names the command a tool input holds (SC-13)', () => {
    const detail = '{\n  "command": "pnpm vitest run src/main/native-chat/shared-skills"\n}'
    expect(nativeChatApprovalSubject({ ...approval, detail })).toBe(
      'pnpm vitest run src/main/native-chat/shared-skills'
    )
  })

  it('keeps a one-line detail and falls back past a multi-line one', () => {
    expect(nativeChatApprovalSubject({ ...approval, detail: 'rm -rf dist' })).toBe('rm -rf dist')
    expect(nativeChatApprovalSubject({ ...approval, detail: 'line one\nline two' })).toBe(
      'Write a file'
    )
    expect(nativeChatApprovalSubject({ title: 'Allow Bash?', detail: null })).toBe('Allow Bash?')
  })
})
