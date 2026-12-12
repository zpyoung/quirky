// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FlowNodeBox } from './FlowNodeBox'

function renderBox(props: Partial<React.ComponentProps<typeof FlowNodeBox>> = {}): void {
  render(
    <svg>
      <FlowNodeBox
        x={0}
        y={0}
        width={140}
        height={46}
        kind="work"
        accentColor="var(--primary)"
        topLabel="CLAUDE"
        bottomLabel="Brainstorm"
        ariaLabel="work node"
        onSelect={vi.fn()}
        {...props}
      />
    </svg>
  )
}

describe('FlowNodeBox', () => {
  afterEach(cleanup)

  it('selects on click and on Enter', () => {
    const onSelect = vi.fn()
    renderBox({ onSelect })
    const node = screen.getByRole('button', { name: 'work node' })
    fireEvent.click(node)
    fireEvent.keyDown(node, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledTimes(2)
  })

  it('reports run status and dimming on the node', () => {
    renderBox({ status: 'failed', dimmed: true })
    const node = screen.getByRole('button', { name: 'work node' })
    expect(node).toHaveAttribute('data-status', 'failed')
    expect(node).toHaveAttribute('data-dimmed', 'true')
  })

  it('leaves status attributes off when none is set', () => {
    renderBox()
    const node = screen.getByRole('button', { name: 'work node' })
    expect(node).not.toHaveAttribute('data-status')
    expect(node).not.toHaveAttribute('data-dimmed')
  })

  it('is not a button when it has no select handler', () => {
    renderBox({ onSelect: undefined })
    expect(screen.queryByRole('button')).toBeNull()
  })
})
