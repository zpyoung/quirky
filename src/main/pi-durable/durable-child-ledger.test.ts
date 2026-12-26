import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestJournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database-test-support'
import type { JournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database'
import { DelegationLedger } from '../native-chat/delegation/delegation-ledger'
import {
  PiDurableChildLedger,
  piDurableChildAllocation,
  piDurableChildAuthorized,
  piDurableChildAuthorizedFor,
  type PiDurableChildOffer,
  type PiDurableChildFrame
} from './durable-child-ledger'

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

function adapter(bound?: () => PiDurableChildOffer | null) {
  const ledger = new DelegationLedger(() => database, Date.now)
  const offer =
    bound ??
    (() => {
      const view = ledger.view(ROOT)
      const committed = (view?.budget?.spentMicros ?? 0) + (view?.budget?.heldMicros ?? 0)
      const live = view?.children.filter((child) => child.endedAt === null).length ?? 0
      const allocationMicros = piDurableChildAllocation(32_000_000, committed, live)
      return allocationMicros === null ? null : { allocationMicros, authorizedMicros: 32_000_000 }
    })
  return new PiDurableChildLedger(ledger, ROOT, LEAD, 'worktree-1', offer)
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
    expect(view?.budget?.spentMicros).toBe(3_875_000)
    expect(view?.budget?.heldMicros).toBe(0)
    const settled = JSON.stringify(view)
    children.record(frame('child-b', 'task-b', 'failed'))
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
    expect(view?.budget?.heldMicros).toBe(2_000_000)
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
    expect(view?.budget?.spentMicros).toBe(2_000_000)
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
    expect(view?.budget?.spentMicros).toBe(3_875_000)
  })

  it('records a terminal-first frame without admission under the same bound', () => {
    const children = adapter()
    children.record(frame('child-a', 'task-a', 'failed'))
    const view = children.view()
    expect(view?.children).toHaveLength(1)
    expect(view?.children[0]?.outcome).toBe('failed')
    expect(view?.children[0]?.id).toBe('child-a')
    expect(view?.budget?.spentMicros).toBe(2_000_000)
  })
})

describe('a required child awaiting its owner, a monitor, a parent stop and a restart', () => {
  it('holds completion, cancels only the required child and counts its spend once', () => {
    const first = adapter()
    first.admit('task-w', false)
    first.admit('task-m', true)
    first.record(frame('worker', 'task-w', 'running'))
    first.record(frame('monitor', 'task-m', 'running', true))
    const restarted = adapter()
    restarted.record(frame('worker', 'task-w', 'awaiting-owner'))
    let view = restarted.view()
    expect(view?.state).toBe('open')
    expect(view?.children).toHaveLength(2)
    expect(view?.children.find((child) => child.id === 'admitted:task-w')?.endedAt).toBeNull()
    expect(view?.budget?.heldMicros).toBe(2_000_000)
    restarted.cancel()
    view = restarted.view()
    expect(
      view?.children.find((child) => child.id === 'admitted:task-w')?.cancelRequestedAt
    ).not.toBeNull()
    expect(
      view?.children.find((child) => child.id === 'admitted:task-m')?.cancelRequestedAt
    ).toBeNull()
    restarted.record(frame('monitor', 'task-m', 'completed', true))
    restarted.deliver()
    expect(restarted.view()?.state).toBe('cancelling')
    restarted.record(frame('worker', 'task-w', 'cancelled'))
    restarted.record(frame('worker', 'task-w', 'completed'))
    restarted.record(frame('monitor', 'task-m', 'failed', true))
    view = restarted.view()
    expect(view?.children).toHaveLength(2)
    expect(view?.children.find((child) => child.id === 'admitted:task-w')?.outcome).toBe(
      'cancelled'
    )
    expect(view?.children.find((child) => child.id === 'admitted:task-m')?.outcome).toBe(
      'succeeded'
    )
    expect(view?.budget?.heldMicros).toBe(0)
    expect(view?.budget?.spentMicros).toBe(2_000_000)
    restarted.deliver()
    expect(restarted.view()?.state).toBe('closed')
    restarted.record(frame('worker', 'task-w', 'cancelled'))
    restarted.record(frame('monitor', 'task-m', 'completed', true))
    restarted.deliver()
    view = restarted.view()
    expect(view?.state).toBe('closed')
    expect(view?.children).toHaveLength(2)
    expect(view?.budget?.spentMicros).toBe(2_000_000)
  })
})
describe('observer loss, owner wait, parent stop and restart before confirmation', () => {
  it('holds the required child unknown, replays its admission once and charges it once', () => {
    const first = adapter()
    first.admit('task-w', false)
    first.admit('task-m', true)
    first.record(frame('worker', 'task-w', 'running'))
    first.record(frame('monitor', 'task-m', 'running', true))
    const restarted = adapter()
    restarted.admit('task-w', false)
    let view = restarted.view()
    expect(view?.state).toBe('open')
    expect(view?.children).toHaveLength(2)
    expect(view?.budget?.heldMicros).toBe(2_000_000)
    restarted.cancel()
    expect(restarted.view()?.state).toBe('cancelling')
    const worker = () => restarted.view()?.children.find((child) => child.id === 'admitted:task-w')
    const monitor = () => restarted.view()?.children.find((child) => child.id === 'admitted:task-m')
    expect(worker()?.endedAt).toBeNull()
    expect(worker()?.outcome).toBeNull()
    expect(worker()?.cancelRequestedAt).not.toBeNull()
    expect(monitor()?.cancelRequestedAt).toBeNull()
    restarted.record(frame('worker', 'task-w', 'awaiting-owner'))
    expect(worker()?.endedAt).toBeNull()
    expect(worker()?.outcome).toBeNull()
    restarted.deliver()
    expect(restarted.view()?.state).toBe('cancelling')
    restarted.record(frame('monitor', 'task-m', 'completed', true))
    restarted.deliver()
    expect(restarted.view()?.state).toBe('cancelling')
    expect(worker()?.endedAt).toBeNull()
    restarted.record(frame('worker', 'task-w', 'cancelled'))
    restarted.record(frame('worker', 'task-w', 'completed'))
    restarted.record(frame('monitor', 'task-m', 'failed', true))
    view = restarted.view()
    expect(view?.children).toHaveLength(2)
    expect(worker()?.outcome).toBe('cancelled')
    expect(monitor()?.outcome).toBe('succeeded')
    expect(view?.budget?.heldMicros).toBe(0)
    expect(view?.budget?.spentMicros).toBe(2_000_000)
    restarted.deliver()
    expect(restarted.view()?.state).toBe('closed')
    const again = adapter()
    again.record(frame('worker', 'task-w', 'cancelled'))
    again.record(frame('monitor', 'task-m', 'completed', true))
    view = again.view()
    expect(view?.children).toHaveLength(2)
    expect(view?.budget?.spentMicros).toBe(2_000_000)
    expect(view?.budget?.heldMicros).toBe(0)
  })
})

describe('admission replay ownership', () => {
  it('refuses to re-admit a known child under changed required or detached ownership', () => {
    const children = adapter()
    children.admit('task-w', false)
    children.admit('task-m', true)
    children.record(frame('worker', 'task-w', 'running'))
    const beforeView = JSON.stringify(children.view())
    expect(() => children.admit('task-w', true)).toThrow('child-admission-conflict')
    expect(() => children.admit('task-m', false)).toThrow('child-admission-conflict')
    expect(JSON.stringify(children.view())).toBe(beforeView)
    children.admit('task-w', false)
    expect(JSON.stringify(children.view())).toBe(beforeView)
  })

  it('refuses admission replay for a terminal child and charges nothing again', () => {
    const children = adapter()
    children.admit('task-w', false)
    children.record(frame('worker', 'task-w', 'running'))
    children.record(frame('worker', 'task-w', 'completed'))
    const settled = JSON.stringify(children.view())
    expect(() => children.admit('task-w', false)).toThrow('child-admission-conflict')
    expect(JSON.stringify(children.view())).toBe(settled)
    expect(children.view()?.budget?.spentMicros).toBe(2_000_000)
  })

  it('refuses admission replay while the tree is cancelling and reserves nothing', () => {
    const cancelling = adapter()
    cancelling.admit('task-x', false)
    cancelling.record(frame('child-x', 'task-x', 'running'))
    cancelling.cancel()
    const held = cancelling.view()?.budget?.heldMicros
    expect(() => cancelling.admit('task-x', false)).toThrow('child-admission-conflict')
    expect(cancelling.view()?.budget?.heldMicros).toBe(held)
    expect(cancelling.view()?.children).toHaveLength(1)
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
    const children = adapter(() => ({ allocationMicros: 0, authorizedMicros: 0 }))
    children.admit('task-p', false)
    children.record(frame('child-p', 'task-p', 'running'))
    children.record(frame('child-p', 'task-p', 'completed'))
    const view = children.view()
    expect(view?.children[0]?.outcome).toBe('succeeded')
    // Unmetered practice claims no held or spent budget: null, never a masked zero.
    expect(view?.budget?.heldMicros).toBeNull()
    expect(view?.budget?.spentMicros).toBeNull()
    const cold = adapter(() => ({ allocationMicros: 0, authorizedMicros: 0 }))
    cold.record(frame('child-p', 'task-p', 'completed'))
    cold.record(frame('child-p', 'task-p', 'running'))
    expect(cold.view()?.children).toHaveLength(1)
    expect(cold.view()?.budget?.heldMicros).toBeNull()
    expect(cold.view()?.budget?.spentMicros).toBeNull()
    const paid = new PiDurableChildLedger(
      new DelegationLedger(() => database, Date.now),
      { id: 'pd-paid-root', projectKey: 'project:worktree-1' },
      LEAD,
      'worktree-1',
      () => ({ allocationMicros: 2_000_000, authorizedMicros: 32_000_000 })
    )
    paid.admit('task-paid', false)
    paid.record(frame('child-paid', 'task-paid', 'running'))
    paid.record(frame('child-paid', 'task-paid', 'completed'))
    expect(paid.view()?.budget?.spentMicros).toBe(2_000_000)
    expect(paid.view()?.budget?.heldMicros).toBe(0)
    expect(children.view()?.budget?.heldMicros).toBeNull()
  })
})

describe('allocation honesty', () => {
  it('refuses a paid child when the slice would be zero', () => {
    expect(piDurableChildAllocation(1, 0, 0)).toBeNull()
    expect(piDurableChildAllocation(8, 0, 0)).toBeNull()
    expect(piDurableChildAllocation(15, 0, 0)).toBeNull()
    expect(piDurableChildAllocation(16, 0, 0)).toBe(1)
    expect(piDurableChildAllocation(160, 0, 0)).toBe(10)
  })

  it('refuses when exhausted or the sibling set is full', () => {
    expect(piDurableChildAllocation(100, 100, 0)).toBeNull()
    expect(piDurableChildAllocation(100, 120, 0)).toBeNull()
    expect(piDurableChildAllocation(160, 0, 16)).toBeNull()
    expect(piDurableChildAllocation(160, 150, 0)).toBeNull()
  })

  it('admits only the vouched practice zero', () => {
    expect(piDurableChildAllocation(0, 0, 0)).toBe(0)
    expect(piDurableChildAllocation(null, 0, 0)).toBeNull()
  })

  it('caps practice children at the sibling limit too', () => {
    expect(piDurableChildAllocation(0, 0, 15)).toBe(0)
    expect(piDurableChildAllocation(0, 0, 16)).toBeNull()
    expect(piDurableChildAllocation(0, 0, 17)).toBeNull()
  })

  it('never classifies a stale session as practice', () => {
    expect(piDurableChildAuthorizedFor(undefined, 'quirky/practice', [])).toBeNull()
    expect(piDurableChildAuthorizedFor(null, 'quirky/practice', [])).toBeNull()
    expect(piDurableChildAuthorizedFor('', 'quirky/practice', [])).toBeNull()
    expect(piDurableChildAuthorizedFor('quirky/practice', 'quirky/practice', [100])).toBe(0)
    expect(piDurableChildAuthorizedFor('paid-model', 'quirky/practice', [])).toBeNull()
    expect(piDurableChildAuthorizedFor('paid-model', 'quirky/practice', [0])).toBeNull()
    expect(piDurableChildAuthorizedFor('paid-model', 'quirky/practice', [100])).toBe(100)
  })

  it('never infers practice for a chosen model', () => {
    expect(piDurableChildAuthorized([], true)).toBeNull()
    expect(piDurableChildAuthorized([0], true)).toBeNull()
    expect(piDurableChildAuthorized([100, 0], true)).toBeNull()
    expect(piDurableChildAuthorized([], false)).toBe(0)
    expect(piDurableChildAuthorized([0], false)).toBe(0)
    expect(piDurableChildAuthorized([100, 50], true)).toBe(50)
  })

  it('cancels a cold child before any new frame, from the ledger alone', () => {
    const first = adapter()
    first.admit('task-a', false)
    first.record(frame('child-a', 'task-a', 'running'))
    const cold = adapter()
    cold.cancel()
    expect(
      cold.view()?.children.find((child) => child.id === 'admitted:task-a')?.cancelRequestedAt
    ).not.toBeNull()
    cold.record(frame('child-a', 'task-a', 'cancelled'))
    cold.deliver()
    expect(cold.view()?.children[0]?.outcome).toBe('cancelled')
    expect(cold.view()?.state).toBe('closed')
  })
})
