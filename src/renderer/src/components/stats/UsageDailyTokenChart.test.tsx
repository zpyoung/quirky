// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CodexUsageDailyChart } from './CodexUsageDailyChart'

afterEach(cleanup)

it.each([false, true])(
  'excludes reasoning once when it is toggled off (separate: %s)',
  (reasoningSeparate) => {
    render(
      <CodexUsageDailyChart
        reasoningSeparate={reasoningSeparate}
        daily={[
          {
            day: '2026-11-03',
            inputTokens: 80,
            cachedInputTokens: 20,
            outputTokens: reasoningSeparate ? 30 : 50,
            reasoningOutputTokens: 20,
            totalTokens: 130
          }
        ]}
      />
    )
    expect(screen.getByText('130')).toBeTruthy()
    const reasoning = screen.getByRole('button', { name: 'Reasoning' })
    fireEvent.click(reasoning)
    expect(reasoning.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText('110')).toBeTruthy()
    fireEvent.click(reasoning)
    expect(screen.getByText('130')).toBeTruthy()
  }
)
