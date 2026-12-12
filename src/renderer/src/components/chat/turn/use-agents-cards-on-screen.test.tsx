// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat-types'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'
import { buildNativeChatTaskRoster } from '../../../../../shared/native-chat-task-roster'
import { AgentsCard } from '../cards/AgentsCard'
import { StaticTaskRoster } from './static-task-roster.test-fixture'
import { AgentDock } from '../panels/AgentDock'
import { useAgentsCardsOnScreen } from './use-agents-cards-on-screen'

// happy-dom has no IntersectionObserver; this one lets each test say how much of a card shows
class FakeObserver implements IntersectionObserver {
  static current: FakeObserver | null = null
  readonly root = null
  readonly rootMargin = ''
  readonly scrollMargin = ''
  readonly thresholds: readonly number[] = []
  readonly targets = new Set<Element>()
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeObserver.current = this
  }
  observe(target: Element): void {
    this.targets.add(target)
  }
  unobserve(target: Element): void {
    this.targets.delete(target)
  }
  disconnect(): void {
    this.targets.clear()
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
  show(ratio: number): void {
    const entries = [...this.targets].map((target): IntersectionObserverEntry => {
      const rect = target.getBoundingClientRect()
      return {
        target,
        isIntersecting: ratio > 0,
        intersectionRatio: ratio,
        boundingClientRect: rect,
        intersectionRect: rect,
        rootBounds: null,
        time: 0
      }
    })
    act(() => this.callback(entries, this))
  }
}

function roster(...entries: NativeChatSubagentEntry[]): StructuredAgentSubagentRoster {
  return new Map(
    entries.map((entry) => [
      entry.id,
      {
        entry,
        rosterItemId: 'roster',
        rosterPosition: { sequence: 1, index: 0 },
        rosterRevision: 1
      }
    ])
  )
}

function Chat({
  agents,
  cardIds
}: {
  agents: StructuredAgentSubagentRoster
  cardIds: readonly string[]
}): React.JSX.Element {
  const scroller = useRef<HTMLDivElement | null>(null)
  const cards = useAgentsCardsOnScreen(scroller)
  return (
    <>
      <div ref={scroller}>
        <AgentsCard agentIds={cardIds} roster={agents} watch={cards.watch} />
      </div>
      <AgentDock roster={agents} agentIdsOnScreen={cards.agentIdsOnScreen} />
    </>
  )
}

const dock = (): HTMLElement | null =>
  screen.queryByRole('region', { name: 'Workers and subagents' })

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', FakeObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  FakeObserver.current = null
})

describe('useAgentsCardsOnScreen with the agent dock', () => {
  it('hides the dock while the card listing the running agent is on screen', () => {
    const agents = roster({ id: 'a', label: 'Explore', state: 'working' })
    render(<Chat agents={agents} cardIds={['a']} />)
    expect(dock()).not.toBeNull()

    FakeObserver.current?.show(1)
    expect(dock()).toBeNull()

    FakeObserver.current?.show(0.2)
    expect(dock()).not.toBeNull()
  })

  it('brings the dock back when an agent the visible card does not list starts', () => {
    const one = roster({ id: 'a', label: 'Explore', state: 'working' })
    const { rerender } = render(<Chat agents={one} cardIds={['a']} />)
    FakeObserver.current?.show(1)
    expect(dock()).toBeNull()

    const two = roster(
      { id: 'a', label: 'Explore', state: 'working' },
      { id: 'b', label: 'Test', state: 'working' }
    )
    rerender(<Chat agents={two} cardIds={['a']} />)
    expect(dock()).not.toBeNull()

    rerender(<Chat agents={two} cardIds={['a', 'b']} />)
    expect(dock()).not.toBeNull()
    expect(screen.queryByText('Explore')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Kicked off 2 subagents/ }))
    expect(screen.getByText('Explore')).toBeTruthy()
    expect(dock()).toBeNull()
  })
})

describe('AgentsCard with the chat task roster', () => {
  it('keeps each task where it started with its final state after the live roster clears', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [
        { id: 'T1', kind: 'agent', label: 'contracts', state: 'working', turnKey: 'turn-1' },
        {
          id: 'bg',
          kind: 'task',
          taskKind: 'command',
          label: 'pnpm dev',
          state: 'working',
          turnKey: 'turn-1'
        },
        { id: 'T1', kind: 'agent', label: 'contracts', state: 'done', turnKey: 'turn-2' },
        { id: 'bg', kind: 'task', label: 'pnpm dev', state: 'failed', turnKey: 'turn-2' }
      ]
    })
    render(
      <StaticTaskRoster roster={roster}>
        <AgentsCard turnKey="turn-1" agentIds={['T1']} roster={new Map()} />
        <AgentsCard turnKey="turn-2" agentIds={[]} roster={new Map()} />
      </StaticTaskRoster>
    )
    const header = screen.getByRole('button', { expanded: true })
    expect(header.textContent).toBe('Tasks · 1 of 2 done · 1 failed')
    // Starts open, and only the originating turn's card exists: turn-2 sightings move no card.
    expect(document.querySelectorAll('[data-task-card]')).toHaveLength(1)
    const card = header.closest('[data-task-card]')
    expect(card?.textContent).toContain('contracts')
    expect(card?.textContent).toContain('pnpm dev')
    const states = [...document.querySelectorAll<HTMLElement>('[data-task-state]')].map(
      (row) => row.dataset.taskState
    )
    expect(states).toEqual(['done', 'failed'])
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('[data-task-state]')).toHaveLength(0)
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(
      [...document.querySelectorAll('[data-task-state]')].map((row) =>
        row.getAttribute('data-task-state')
      )
    ).toEqual(['done', 'failed'])
  })
})
