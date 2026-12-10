// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatStructuredQuestionCard } from './NativeChatStructuredQuestionCard'
import type { AgentJournalQuestion } from '../../../../shared/agent-session-journal-types'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(...questions: AgentJournalQuestion[]) {
  const onAnswer = vi.fn()
  const onCancel = vi.fn()
  act(() =>
    root.render(
      <TooltipProvider>
        <NativeChatStructuredQuestionCard
          questions={questions}
          onAnswer={onAnswer}
          onCancel={onCancel}
        />
      </TooltipProvider>
    )
  )
  return { onAnswer, onCancel }
}
function action(label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label
  )
  if (!button) {
    throw new Error(`Missing ${label} button`)
  }
  return button
}

function submit(): void {
  act(() => action('Submit').click())
}

const input: AgentJournalQuestion = {
  id: 'text',
  question: 'Enter text',
  options: [],
  multiSelect: false,
  freeTextQuestionId: 'text',
  freeTextInput: { allowEmpty: true, placeholder: 'Provider placeholder' }
}

describe('structured extension question cards', () => {
  it('submits an empty input as an answer', () => {
    const { onAnswer } = render(input)
    expect(container.querySelector('input')?.placeholder).toBe('Provider placeholder')
    submit()
    expect(onAnswer).toHaveBeenCalledWith({
      kind: 'answers',
      answers: [{ questionId: 'text', optionIds: [], other: '' }]
    })
  })

  it('renders the editor prefill and preserves whitespace, newlines and Unicode separators', () => {
    const text = ' first\nsecond\u2028third\u2029fourth '
    const { onAnswer } = render({
      ...input,
      freeTextInput: { allowEmpty: true, multiline: true, initialValue: text }
    })
    expect(container.querySelector('textarea')?.value).toBe(text)
    expect(container.querySelector('input')).toBeNull()
    submit()
    expect(onAnswer).toHaveBeenCalledWith({
      kind: 'answers',
      answers: [{ questionId: 'text', optionIds: [], other: text }]
    })
  })

  it('shows the default hint in an editor box that has no hint of its own', () => {
    render({ ...input, freeTextInput: { allowEmpty: true, multiline: true, initialValue: '' } })
    expect(container.querySelector('textarea')?.placeholder).toBe('Type your answer')
  })

  it('submits the text the user edited in the editor, not its prefill', () => {
    const { onAnswer } = render({
      ...input,
      freeTextInput: { allowEmpty: true, multiline: true, initialValue: 'prefill' }
    })
    const textarea = container.querySelector('textarea')
    if (!textarea) {
      throw new Error('Missing editor textarea')
    }
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    act(() => {
      setValue?.call(textarea, 'prefill, then edited\nsecond line')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    submit()
    expect(onAnswer).toHaveBeenCalledWith({
      kind: 'answers',
      answers: [{ questionId: 'text', optionIds: [], other: 'prefill, then edited\nsecond line' }]
    })
  })

  it('keeps legacy empty input disabled', () => {
    const { onAnswer } = render({ ...input, freeTextInput: undefined })
    expect(action('Submit').disabled).toBe(true)
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it('returns to the first missing answer and retains the later choice', () => {
    const { onAnswer } = render(
      { ...input, freeTextInput: undefined },
      {
        id: 'format',
        question: 'Choose a format',
        options: [{ id: 'plain', label: '' }],
        multiSelect: true
      }
    )
    expect(action('Next').disabled).toBe(true)
    act(() => action('Next question').click())
    act(() => container.querySelector<HTMLButtonElement>('button[aria-pressed]')!.click())
    submit()
    expect(container.querySelector('input')).not.toBeNull()
    expect(onAnswer).not.toHaveBeenCalled()

    const field = container.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field,
        'notes'
      )
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => action('Next').click())
    submit()
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      kind: 'answers',
      answers: [
        { questionId: 'text', optionIds: [], other: 'notes' },
        { questionId: 'format', optionIds: ['plain'] }
      ]
    })
  })

  it('keeps select-only questions limited to their offered values', () => {
    const { onAnswer } = render({
      id: 'q1',
      question: 'Select',
      options: [{ id: 'opaque-index-0', label: 'Choice' }],
      multiSelect: false
    })
    expect(container.querySelector('input')).toBeNull()
    const button = container.querySelector('button[aria-pressed]')
    if (!button) {
      throw new Error('Missing choice button')
    }
    act(() => button.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    submit()
    expect(onAnswer).toHaveBeenCalledWith({
      kind: 'answers',
      answers: [{ questionId: 'q1', optionIds: ['opaque-index-0'] }]
    })
  })
})
