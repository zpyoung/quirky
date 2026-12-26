import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestJournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database-test-support'
import type { JournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database'
import { DelegationLedger } from '../native-chat/delegation/delegation-ledger'
import { PiDurableChildLedger, type PiDurableChildFrame } from './durable-child-ledger'

const ROOT = { id: 'pd-session-1', projectKey: 'project:worktree-1' }
const LEAD = { sessionId: 'session-1', hostId: 'local' }

let folder: string
let database: JournalHostDatabase

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'quirky-durable-children-'))
  database = openTestJournalHostDatabase(folder)
})

afterEach(() => {
  database.close()
  rmSync(folder, { recursive: true, force: true })
})

function adapter(bound: () => number | null = () => 10_000_000) {
  return new PiDurableChildLedger(
    new DelegationLedger(() => database, Date.now),
    ROOT,
    LEAD,
    'worktree-1',
    bound
  )
}

const frame = (
  child: string,
  parent: string,
  state: string,
  detached = false
): PiDurableChildFrame => ({
  child,
  parent,
  state,
  detached
})

describe('PiDurableChildLedger admission and settlement', () => {
  it('refuses admission when no authorized budget can be told', () => {
    const children = adapter(() => null)
    expect(() => children.admit('task-1', false)).toThrow('child-budget-unknown')
    expect(children.view()).toBeNull()
  })

  it('settles two admitted children out of order, exactly once each, conservatively at the first bound', () => {
    const children = adapter()
    children.admit('task-a', false)
    children.admit('task-b', false)
    children.record(frame('child-a', 'task-a', 'running'))
    children.record(frame('child-b', 'task-b', 'running'))
    children.record(frame('child-b', 'task-b', 'completed'))
    let view = children.view()
    expect(view?.children.find((child) => child.id === 'admitted:task-a')?.endedAt).toBeNull()
    expect(view?.children.find((child) => child.id === 'admitted:task-b')?.endedAt).not.toBeNull()
    expect(view?.state).toBe('open')
    children.record(frame('child-a', 'task-a', 'completed'))
    view = children.view()
    expect(view?.children.map((child) => child.outcome).sort()).toEqual(['succeeded', 'succeeded'])
    expect(view?.budget?.spentMicros).toBe(10_000_000)
    expect(view?.budget?.heldMicros).toBe(0)
    const settled = JSON.stringify(view)
    children.record(frame('child-b', 'task-b', 'failed'))
    children.record(frame('child-a', 'task-a', 'running'))
    expect(JSON.stringify(children.view())).toBe(settled)
    children.deliver()
    expect(children.view()?.state).toBe('closed')
  })

  it('does not close the root on a terminal-first frame before a sibling attaches', () => {
    const children = adapter()
    children.admit('task-a', false)
    children.record(frame('child-a', 'task-a', 'completed'))
    children.admit('task-b', false)
    children.record(frame('child-b', 'task-b', 'running'))
    expect(children.view()?.state).toBe('open')
    children.record(frame('child-b', 'task-b', 'failed'))
    children.deliver()
    const view = children.view()
    expect(view?.state).toBe('closed')
    expect(view?.children.find((child) => child.id === 'admitted:task-b')?.outcome).toBe('failed')
  })

  it('keeps a detached monitor out of spend and parent cancellation', () => {
    const children = adapter()
    children.admit('task-w', false)
    children.admit('task-m', true)
    children.record(frame('worker', 'task-w', 'running'))
    children.record(frame('monitor', 'task-m', 'running', true))
    let view = children.view()
    expect(view?.children.find((child) => child.id === 'admitted:task-m')?.budgetState).toBeNull()
    expect(view?.budget?.heldMicros).toBe(10_000_000)
    children.cancel()
    view = children.view()
    expect(
      view?.children.find((child) => child.id === 'admitted:task-w')?.cancelRequestedAt
    ).not.toBeNull()
    expect(
      view?.children.find((child) => child.id === 'admitted:task-m')?.cancelRequestedAt
    ).toBeNull()
    children.record(frame('worker', 'task-w', 'cancelled'))
    children.record(frame('monitor', 'task-m', 'completed', true))
    view = children.view()
    expect(view?.children.find((child) => child.id === 'admitted:task-w')?.outcome).toBe(
      'cancelled'
    )
    expect(view?.children.find((child) => child.id === 'admitted:task-m')?.outcome).toBe(
      'succeeded'
    )
    expect(view?.budget?.heldMicros).toBe(0)
    expect(view?.budget?.spentMicros).toBe(10_000_000)
  })

  it('rebinds after a restart from the ledger alone, without re-admission', () => {
    const first = adapter()
    first.admit('task-a', false)
    first.admit('task-b', false)
    first.record(frame('child-a', 'task-a', 'running'))
    const second = adapter()
    second.record(frame('child-a', 'task-a', 'running'))
    second.record(frame('child-b', 'task-b', 'completed'))
    second.record(frame('child-a', 'task-a', 'failed'))
    const view = second.view()
    expect(view?.children).toHaveLength(2)
    expect(view?.children.find((child) => child.id === 'admitted:task-a')?.outcome).toBe('failed')
    expect(view?.children.find((child) => child.id === 'admitted:task-b')?.outcome).toBe(
      'succeeded'
    )
    expect(view?.budget?.heldMicros).toBe(0)
    expect(view?.budget?.spentMicros).toBe(10_000_000)
  })

  it('records a terminal-first frame without admission under the same bound', () => {
    const children = adapter()
    children.record(frame('child-a', 'task-a', 'failed'))
    const view = children.view()
    expect(view?.children).toHaveLength(1)
    expect(view?.children[0]?.outcome).toBe('failed')
    expect(view?.children[0]?.id).toBe('child-a')
    expect(view?.budget?.spentMicros).toBe(10_000_000)
  })
})

describe('admission correlation across restarts', () => {
  it('dedupes a duplicate terminal frame after restart via the persisted binding', () => {
    const first = adapter()
    first.admit('task-a', false)
    first.record(frame('child-a', 'task-a', 'running'))
    first.record(frame('child-a', 'task-a', 'completed'))
    const settledSpent = first.view()?.budget?.spentMicros
    const second = adapter()
    second.record(frame('child-a', 'task-a', 'completed'))
    second.record(frame('child-a', 'task-a', 'running'))
    const view = second.view()
    expect(view?.children).toHaveLength(1)
    expect(view?.children[0]?.id).toBe('admitted:task-a')
    expect(view?.budget?.spentMicros).toBe(settledSpent)
    expect(view?.budget?.heldMicros).toBe(0)
  })

  it('admits a zero-bound practice child without reserving spend', () => {
    const children = adapter(() => 0)
    children.admit('task-p', false)
    children.record(frame('child-p', 'task-p', 'running'))
    children.record(frame('child-p', 'task-p', 'completed'))
    const view = children.view()
    expect(view?.children[0]?.outcome).toBe('succeeded')
    expect(view?.budget?.spentMicros).toBe(0)
    expect(view?.budget?.heldMicros).toBe(0)
  })
})
