import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import StatusIndicator, { type Status } from './StatusIndicator'

vi.mock('@/components/StateIndicatorTooltip', async () => {
  const { createElement } = await import('react')
  return {
    StateIndicatorTooltip: ({
      label,
      children
    }: {
      label: string | null
      children: React.ReactElement
    }) =>
      label === null
        ? children
        : createElement('span', { 'data-state-indicator-tooltip': label }, children)
  }
})

function renderMarkup(status: Status): string {
  return renderToStaticMarkup(React.createElement(StatusIndicator, { status }))
}

function renderDotClassNames(status: Status): string[] {
  const markup = renderMarkup(status)
  const dotClassName = markup.match(/<span class="([^"]*rounded-full[^"]*)"/)?.[1]

  expect(dotClassName).toBeDefined()

  return dotClassName!.split(/\s+/)
}

describe('StatusIndicator', () => {
  it('renders working as the pulsing blue dot', () => {
    const markup = renderMarkup('working')

    // The spinner's own classes and animation contract belong to AgentWorkingSpinner.test.tsx;
    // this pins only that 'working' reaches for it.
    expect(markup).toContain('data-agent-spinner')
  })

  it('renders monitoring as a small pulsing ring', () => {
    const markup = renderMarkup('monitoring')

    expect(markup).toContain('data-state-indicator-tooltip="Monitoring background tasks"')
    expect(markup).not.toContain(' title=')
    expect(markup).toContain('<circle')
    expect(markup).not.toContain('stroke-dasharray')
    expect(markup).toContain('animate-pulse')
    expect(markup).toContain('text-agent-working')
    expect(markup).not.toContain('data-agent-spinner')
  })

  it('renders permission as a filled dot in the agent-question color', () => {
    const markup = renderMarkup('permission')

    expect(markup).toContain('bg-agent-question')
    expect(markup).not.toContain('<svg')
    expect(markup).not.toContain('data-agent-spinner')
  })

  it('renders active as a solid green dot', () => {
    expect(renderDotClassNames('active')).toContain('bg-agent-done')
  })

  it('renders done as a green ring with a check', () => {
    const markup = renderMarkup('done')

    expect(markup).toContain('text-agent-done')
    expect(markup).toContain('<path')
  })

  it('renders inactive as a hollow ring', () => {
    const markup = renderMarkup('inactive')

    expect(markup).toContain('<circle')
    expect(markup).not.toContain('stroke-dasharray')
    expect(markup).not.toContain('<path')
  })

  it("renders a user's Stop as a muted ring with a gap, not the fault red", () => {
    const markup = renderMarkup('interrupted')

    expect(markup).toContain('stroke-dasharray')
    expect(markup).toContain('text-muted-foreground')
    expect(markup).not.toContain('text-agent-failed')
  })

  it('renders failed as a broken red ring', () => {
    const markup = renderMarkup('failed')

    expect(markup).toContain('stroke-dasharray')
    expect(markup).toContain('text-agent-failed')
  })

  it('stops the monitoring pulse under reduced motion', () => {
    expect(renderMarkup('monitoring')).toContain('motion-reduce:animate-none')
  })

  it.each([
    ['working', 'Working'],
    ['permission', 'Needs permission'],
    ['failed', 'Failed'],
    ['inactive', 'Inactive']
  ] as const)('names the %s shape for assistive technology', (status, label) => {
    expect(renderMarkup(status)).toContain(`aria-label="${label}"`)
  })

  it.each([
    ['working', 'Working'],
    ['monitoring', 'Monitoring background tasks'],
    ['permission', 'Needs permission'],
    ['interrupted', 'Interrupted'],
    ['done', 'Done']
  ] as const)('labels the agent-derived %s workspace state', (status, label) => {
    const markup = renderMarkup(status)

    expect(markup).toContain(`data-state-indicator-tooltip="${label}"`)
    expect(markup).not.toContain(' title=')
  })

  it.each(['active', 'inactive'] as const)(
    'does not label the passive %s workspace state',
    (status) => {
      const markup = renderMarkup(status)

      expect(markup).not.toContain('data-state-indicator-tooltip')
      expect(markup).not.toContain(' title=')
    }
  )

  it('lets an enclosing action own the tooltip', () => {
    const markup = renderToStaticMarkup(
      React.createElement(StatusIndicator, { status: 'working', showTooltip: false })
    )

    expect(markup).not.toContain('data-state-indicator-tooltip')
    expect(markup).toContain('data-agent-spinner')
  })
})
