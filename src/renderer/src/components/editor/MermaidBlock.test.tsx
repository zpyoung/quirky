// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MermaidRenderer } from './mermaid-diagram'

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const state: { renderer: MermaidRenderer | null; load: () => Promise<void> } = {
    renderer: null,
    load: async () => {}
  }
  return {
    state,
    listeners,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    read: () => state.renderer,
    load: () => state.load()
  }
})

vi.mock('./mermaid-renderer', () => ({
  mermaidRenderer: {
    subscribe: store.subscribe,
    read: store.read,
    load: store.load
  }
}))

import MermaidBlock from './MermaidBlock'

const SOURCE = 'flowchart TD\n A["Sync with main"]'
const DIAGRAM = '<svg class="pele"><text>Sync with main</text></svg>'

function finishLoading(renderer: MermaidRenderer): void {
  act(() => {
    store.state.renderer = renderer
    store.listeners.forEach((listener) => listener())
  })
}

beforeEach(() => {
  store.state.renderer = null
  store.state.load = async () => {}
  store.listeners.clear()
})
afterEach(cleanup)

describe('MermaidBlock', () => {
  it('shows the pending source until the renderer is loaded, then the drawn diagram', () => {
    const { container } = render(
      <MermaidBlock content={SOURCE} pendingContent={<pre>pending source</pre>} />
    )
    expect(screen.getByText('pending source')).toBeTruthy()

    finishLoading(() => ({ svg: DIAGRAM, width: 10, height: 10 }))
    expect(screen.queryByText('pending source')).toBeNull()
    expect(container.querySelector('.mermaid-block svg')).not.toBeNull()
  })

  it('shows the source with the renderer error when the diagram cannot be drawn', () => {
    const { container } = render(<MermaidBlock content={SOURCE} />)
    finishLoading(() => {
      throw new Error('Parse error')
    })
    expect(screen.getByText(/Diagram error: Parse error/)).toBeTruthy()
    expect(container.querySelector('pre code')?.textContent).toBe(SOURCE)
  })

  it('offers to expand a drawn diagram with its current colours', () => {
    const onExpand = vi.fn()
    const { container } = render(<MermaidBlock content={SOURCE} onExpand={onExpand} />)
    finishLoading(() => ({ svg: DIAGRAM, width: 10, height: 10 }))

    const expand = screen.getByRole('button', { name: 'Expand diagram' })
    fireEvent.click(expand)
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(onExpand.mock.calls[0][0].svg).toContain('Sync with main')

    fireEvent.click(container.querySelector('svg')!)
    expect(onExpand).toHaveBeenCalledTimes(2)
    expect(document.activeElement).toBe(expand)

    const selection = vi.spyOn(window, 'getSelection')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the component only reads isCollapsed.
    selection.mockReturnValue({ isCollapsed: false } as Selection)
    fireEvent.click(container.querySelector('svg')!)
    expect(onExpand).toHaveBeenCalledTimes(2)
    selection.mockRestore()
  })

  it('does not draw while rendering is disabled', () => {
    render(
      <MermaidBlock
        content={SOURCE}
        renderEnabled={false}
        pendingContent={<pre>streaming source</pre>}
      />
    )
    finishLoading(() => ({ svg: DIAGRAM, width: 10, height: 10 }))
    expect(screen.getByText('streaming source')).toBeTruthy()
  })
})
