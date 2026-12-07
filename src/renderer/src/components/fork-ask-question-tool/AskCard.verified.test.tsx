// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../../shared/avatar/avatar-agent-contract'
import { AskCard } from './AskCard'
import type { AskCardModel } from './ask-card-model'

afterEach(() => cleanup())

const HOLD_LINES = [
  'The avatar wants to: approve a command',
  '',
  'Commands it would run:',
  '- in acme/payments: pnpm test --filter api'
]

function holdModel(lines: string[]): AskCardModel {
  return {
    askId: 'ask_1',
    status: 'registered',
    spec: {
      questions: [
        {
          id: 'approve',
          type: 'confirm',
          header: 'The avatar needs you',
          question: lines.join('\n'),
          required: true,
          default: false
        }
      ]
    },
    partial: {}
  }
}

function renderHold(lines: string[]): HTMLElement {
  const { container } = render(
    <AskCard model={holdModel(lines)} onSubmit={vi.fn()} onCancel={vi.fn()} />
  )
  return container
}

function questionText(container: HTMLElement): string | undefined {
  return container.querySelector('p.whitespace-pre-wrap')?.textContent ?? undefined
}

describe('AskCard verified hold text', () => {
  it('drops the old-client line when it is the last line', () => {
    const container = renderHold([...HOLD_LINES, AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE])

    expect(container).not.toHaveTextContent(AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE)
    expect(questionText(container)).toBe(HOLD_LINES.join('\n'))
  })

  it('leaves text without the old-client line unchanged', () => {
    expect(questionText(renderHold(HOLD_LINES))).toBe(HOLD_LINES.join('\n'))
  })

  it('keeps the line when it appears but is not last', () => {
    const lines = [AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE, ...HOLD_LINES]

    expect(questionText(renderHold(lines))).toBe(lines.join('\n'))
  })

  it('keeps a last line that only ends with the old-client words', () => {
    const lines = [...HOLD_LINES, `Note: ${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}`]

    expect(questionText(renderHold(lines))).toBe(lines.join('\n'))
  })
})
