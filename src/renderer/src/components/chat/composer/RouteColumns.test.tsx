// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RouteModel } from './picker-route'
import { RouteColumns } from './RouteColumns'
import { TooltipProvider } from '@/components/ui/tooltip'

const MODELS: RouteModel[] = [
  { id: 'openrouter/openai/gpt-5.5', label: 'GPT-5.5' },
  { id: 'openai/gpt-5.6', label: 'GPT-5.6' },
  { id: 'openai-codex/gpt-5.5', label: 'GPT-5.5' },
  { id: 'openai/gpt-5.5', label: 'GPT-5.5' }
]

function renderColumns(models: RouteModel[] = MODELS, selected?: string) {
  const onSelect = vi.fn()
  render(
    <TooltipProvider>
      <RouteColumns models={models} selected={selected} onSelect={onSelect} disabled={false} />
    </TooltipProvider>
  )
  return { onSelect }
}

const radioRows = () => screen.getAllByRole('radio')

afterEach(cleanup)

describe('RouteColumns', () => {
  it('keeps identical models together, repeating the provider on every row', () => {
    renderColumns(MODELS, 'openai-codex/gpt-5.5')
    const rows = radioRows()
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('GPT-5.5'),
      expect.stringContaining('GPT-5.5'),
      expect.stringContaining('GPT-5.5'),
      expect.stringContaining('GPT-5.6')
    ])
    expect(rows[0]).toHaveTextContent('OpenAI API')
    expect(rows[1]).toHaveTextContent('OpenAI Codex')
    expect(rows[2]).toHaveTextContent('OpenRouter')
    expect(rows[1]).toHaveAttribute('aria-checked', 'true')
    expect(rows[1]).toHaveAttribute('tabIndex', '0')
    expect(rows[0]).toHaveAttribute('tabIndex', '-1')
  })

  it('reveals the full route on keyboard focus without replacing the provider', async () => {
    renderColumns()
    const row = screen.getByRole('radio', { name: 'GPT-5.5, OpenAI API' })
    fireEvent.focus(row)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('openai/gpt-5.5')
    expect(row).toHaveTextContent('OpenAI API')
  })

  it('surfaces other providers from the catalog description', () => {
    renderColumns([
      { id: 'deepseek/deepseek-v4-pro', label: 'DeepSeek V4 Pro', description: 'deepseek' },
      { id: 'openai/gpt-5.5', label: 'GPT-5.5' }
    ])
    expect(screen.getByRole('button', { name: 'deepseek' })).toBeInTheDocument()
    const row = screen.getByRole('radio', { name: 'DeepSeek V4 Pro, deepseek' })
    expect(row).toHaveTextContent('deepseek')

    fireEvent.click(screen.getByRole('button', { name: 'deepseek' }))
    expect(radioRows()).toHaveLength(1)
    expect(radioRows()[0]).toBe(row)
  })

  it('searches label, provider and ID, and respects the provider filter', () => {
    renderColumns()
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'codex' } })
    expect(radioRows()).toHaveLength(1)
    expect(radioRows()[0]).toHaveTextContent('GPT-5.5')

    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter' }))
    expect(radioRows()).toHaveLength(1)

    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'zzz' } })
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(screen.getByText(/No models match/)).toBeInTheDocument()
  })

  it('moves focus with the arrow keys and selects on click', () => {
    const { onSelect } = renderColumns()
    const first = radioRows()[0]
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(radioRows()[1])
    fireEvent.click(radioRows()[2])
    expect(onSelect).toHaveBeenCalledWith('openrouter/openai/gpt-5.5')
  })

  it('hides the provider column when no model carries provider data', () => {
    renderColumns([{ id: 'gpt-5.5', label: 'GPT-5.5' }])
    expect(screen.queryByRole('button', { name: 'All providers' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Provider' })).not.toBeInTheDocument()
    expect(radioRows()).toHaveLength(1)
    expect(screen.getByRole('radio', { name: 'GPT-5.5' })).toBeInTheDocument()
  })
})
