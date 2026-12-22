import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/shared/sidebar-inputs-switch', () => ({
  QUIRKY_SIDEBAR_INPUTS_IS_MAIN: true
}))

import {
  SetCollapsedParams,
  type SetCollapsedRequest
} from '../../../src/shared/rpc-contract/workspace-view-collapse-params'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { INITIAL_MOBILE_VIEW } from '../worktree/workspace-view-settings'
import {
  PENDING_VIEW_CHANGE_STALE_MS,
  addPendingViewChange,
  reconcilePendingViewChanges,
  withPendingViewChanges,
  type PendingViewChange
} from './host-view-pending-changes'
import {
  useSwitchedHostPendingViewChanges,
  type HostPendingViewChanges,
  type PendingViewOutcome
} from './use-host-pending-view-changes'

const ok = () => rpcOk({ collapsed: true, applied: true })
const refused = (code: string) => rpcFail(code, code)

function mount(sendRequest: (method: string, params: unknown) => Promise<RpcResponse>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook calls only sendRequest.
  const client = { sendRequest: vi.fn(sendRequest) } as unknown as RpcClient
  const hook = mountHook(() => useSwitchedHostPendingViewChanges(client), undefined)
  const current = (): HostPendingViewChanges => hook.current!
  const pending = () => current().status.pending
  /** Sends one view change and keeps the outcome it will report. */
  const sendView = (change: { groupBy?: 'none'; sortBy?: 'name' | 'recent' }) => {
    let outcome!: Promise<PendingViewOutcome>
    act(() => {
      outcome = current().controls.sendView(change, change)
    })
    return outcome
  }
  return { client, current, pending, sendView }
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the phone’s own option changes', () => {
  it('show as pending until the desktop acknowledges them', async () => {
    const answer = deferredPromise<RpcResponse>()
    const screen = mount(() => answer.promise)
    const outcome = screen.sendView({ groupBy: 'none' })
    expect(screen.pending()).toHaveLength(1)
    answer.resolve(ok())
    await flush()
    expect(await outcome).toBe('settled')
    expect(screen.pending()).toEqual([])
  })

  it('drop a refused change and say it was refused', async () => {
    const screen = mount(async () => refused('invalid_params'))
    const outcome = screen.sendView({ groupBy: 'none' })
    await flush()
    expect(await outcome).toBe('refused')
    expect(screen.pending()).toEqual([])
  })

  it('stay quiet about a refusal of a change a later one replaced', async () => {
    const answers: ((reply: RpcResponse) => void)[] = []
    const screen = mount(() => new Promise((resolve) => answers.push(resolve)))
    const first = screen.sendView({ sortBy: 'name' })
    void screen.sendView({ sortBy: 'recent' })
    answers[0](refused('invalid_params'))
    await flush()
    expect(await first).toBe('waiting')
    expect(screen.pending()).toHaveLength(1)
  })

  it('keep a change the desktop has not answered, saying so after ten seconds', () => {
    vi.useFakeTimers()
    const screen = mount(() => new Promise(() => {}))
    void screen.sendView({ sortBy: 'name' })
    expect(screen.current().status.stale).toBe(false)
    act(() => {
      vi.advanceTimersByTime(PENDING_VIEW_CHANGE_STALE_MS)
    })
    expect(screen.current().status.stale).toBe(true)
    expect(screen.pending()).toHaveLength(1)
  })

  it('keep a change whose request dropped, and resend it after a reconnect', async () => {
    const screen = mount(async () => {
      throw new Error('client_disconnected')
    })
    void screen.sendView({ sortBy: 'name' })
    await flush()
    expect(screen.pending()).toHaveLength(1)
    const sentByOpId = screen.current().controls.lastOpId()
    act(() => {
      screen.current().controls.reconcile({ sortBy: 'recent' }, { resend: true, sentByOpId })
    })
    expect(screen.client.sendRequest).toHaveBeenCalledTimes(2)
    act(() => {
      screen.current().controls.reconcile({ sortBy: 'name' }, { resend: false, sentByOpId })
    })
    expect(screen.pending()).toEqual([])
  })

  it('report a host without ui.setCollapsed, which then takes the whole list', async () => {
    const screen = mount(async () => refused('method_not_found'))
    let outcome: Promise<PendingViewOutcome> | null = null
    act(() => {
      outcome = screen.current().controls.sendCollapse('repo:quirky', true)
    })
    await flush()
    expect(await outcome).toBe('unavailable')
    expect(screen.pending()).toEqual([])
  })

  it('send collapses under one writer with a growing seq', async () => {
    const sent: SetCollapsedRequest[] = []
    const screen = mount(async (_method, params) => {
      sent.push(SetCollapsedParams.parse(params))
      return ok()
    })
    act(() => void screen.current().controls.sendCollapse('a', true))
    act(() => void screen.current().controls.sendCollapse('a', false))
    await flush()
    const [first, second] = sent
    expect(second.opId.writer).toBe(first.opId.writer)
    expect(second.opId.seq).toBeGreaterThan(first.opId.seq)
  })

  it('keep the same controls while changes come and go', async () => {
    const screen = mount(async () => ok())
    const before = screen.current().controls
    void screen.sendView({ sortBy: 'name' })
    await flush()
    expect(screen.current().controls).toBe(before)
  })
})

describe('pending changes over the desktop’s values', () => {
  const collapse = (opId: number, collapsed: boolean): PendingViewChange => ({
    opId,
    sentAt: 0,
    kind: 'collapse',
    key: 'k',
    collapsed
  })

  it('lay the desired values over the view, oldest first', () => {
    const view = withPendingViewChanges(INITIAL_MOBILE_VIEW, [
      { opId: 1, sentAt: 0, kind: 'view', patch: { groupBy: 'none' }, payload: {} },
      collapse(2, true),
      { opId: 3, sentAt: 0, kind: 'view', patch: { groupBy: 'pr-status' }, payload: {} }
    ])
    expect(view.groupBy).toBe('pr-status')
    expect(view.collapsedGroups).toEqual(['k'])
  })

  it('keep only the latest intent for a section toggled twice', () => {
    const pending = addPendingViewChange([collapse(1, true)], collapse(2, false))
    expect(pending.map((change) => change.opId)).toEqual([2])
    // The desktop already shows it expanded, the latest intent, so nothing waits.
    expect(reconcilePendingViewChanges(pending, { collapsedGroups: [] }, 2)).toEqual([])
  })

  it('judge only changes sent before the read', () => {
    const pending = [collapse(3, true)]
    expect(reconcilePendingViewChanges(pending, { collapsedGroups: ['k'] }, 2)).toHaveLength(1)
    expect(reconcilePendingViewChanges(pending, { collapsedGroups: ['k'] }, 3)).toEqual([])
  })

  it('leave a value a later change also writes to that change', () => {
    const narrowed: PendingViewChange = {
      opId: 1,
      sentAt: 0,
      kind: 'view',
      patch: {},
      payload: { visibleWorkspaceHostIds: ['ssh:a'], workspaceHostScope: 'ssh:a' }
    }
    const widened: PendingViewChange = {
      opId: 2,
      sentAt: 0,
      kind: 'view',
      patch: {},
      payload: { visibleWorkspaceHostIds: ['ssh:a', 'local'] }
    }
    const pending = addPendingViewChange([narrowed], widened)
    expect(pending).toHaveLength(2)
    // The scope the first wrote holds; its host list is the second's to settle.
    const waiting = reconcilePendingViewChanges(pending, { workspaceHostScope: 'ssh:a' }, 2)
    expect(waiting.map((change) => change.opId)).toEqual([2])
  })
})
