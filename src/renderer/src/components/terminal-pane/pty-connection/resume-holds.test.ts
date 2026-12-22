import { describe, expect, it, vi } from 'vitest'
import { isPaneResumingInPlace } from '@/lib/pane-spawn-deferral-registry'
import type { ColdRestoreAgentResumeStartup } from './fresh-spawn-types'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { holdInPlaceResumeUntilSettled } from './in-place-resume-hold'

const wakeRequests = vi.hoisted(() => ({ take: vi.fn(() => false) }))
vi.mock('@/lib/sleeping-agent-wake-requests', () => ({
  takeSleepingAgentWakeRequest: wakeRequests.take
}))
vi.mock('./deferred-session-reattach-connect', () => ({ startDeferredSessionReattach: vi.fn() }))

import {
  deferHiddenAgentResume,
  noteHiddenAgentResumePtyEnded
} from './hidden-agent-resume-deferral'

function hiddenPaneSession(): ConnectPanePtySession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deferHiddenAgentResume reads only these session members.
  return {
    disposed: false,
    cacheKey: 'tab-1:leaf-1',
    deps: { isVisibleRef: { current: false } },
    transport: { getPtyId: () => null },
    hibernatedWakeTarget: null,
    hibernatedWakeInFlightClaimKey: null,
    wakeHibernatedAgentPane: () => Promise.resolve('pty-1')
  } as unknown as ConnectPanePtySession
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deferHiddenAgentResume reads only the record entry.
const startup = {
  sleepingRecordEntry: { paneKey: 'tab-1:leaf-1', record: { paneKey: 'tab-1:leaf-1' } }
} as unknown as ColdRestoreAgentResumeStartup

describe('deferHiddenAgentResume', () => {
  it('holds again once a pane a background wake released has gone back to sleep', () => {
    const session = hiddenPaneSession()
    wakeRequests.take.mockReturnValueOnce(true)

    expect(deferHiddenAgentResume(session, startup)).toBe(false)
    // A fallback in the same connect keeps the background wake's release.
    expect(deferHiddenAgentResume(session, startup)).toBe(false)

    noteHiddenAgentResumePtyEnded(session)
    expect(deferHiddenAgentResume(session, startup)).toBe(true)
  })

  it('releases the hold under a record key the pane no longer holds', async () => {
    const { isPaneSpawnDeferred } = await import('@/lib/pane-spawn-deferral-registry')
    const session = hiddenPaneSession()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deferHiddenAgentResume reads only the record entry.
    const legacyStartup = {
      sleepingRecordEntry: { paneKey: 'tab-1:2', record: { paneKey: 'tab-1:2' } }
    } as unknown as ColdRestoreAgentResumeStartup

    expect(deferHiddenAgentResume(session, legacyStartup)).toBe(true)
    expect(isPaneSpawnDeferred('tab-1:2')).toBe(true)
    expect(deferHiddenAgentResume(session, startup)).toBe(true)

    expect(isPaneSpawnDeferred('tab-1:2')).toBe(false)
    expect(isPaneSpawnDeferred('tab-1:leaf-1')).toBe(true)
  })
})

function startupFor(paneKey: string): ColdRestoreAgentResumeStartup {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hold reads only sleepingRecordEntry.paneKey.
  return { sleepingRecordEntry: { paneKey } } as ColdRestoreAgentResumeStartup
}

function isLiveUnless(disposed: boolean): () => boolean {
  return () => !disposed
}

function deferred(): { promise: Promise<unknown>; resolve: () => void; reject: () => void } {
  let resolve = (): void => {}
  let reject = (): void => {}
  const promise = new Promise<unknown>((res, rej) => {
    resolve = () => res(null)
    reject = () => rej(new Error('spawn failed'))
  })
  return { promise, resolve, reject }
}

describe('holdInPlaceResumeUntilSettled', () => {
  it('owns the record while the start runs, through a nested start, and releases on settle', async () => {
    const outer = deferred()
    const inner = deferred()
    holdInPlaceResumeUntilSettled(isLiveUnless(false), startupFor('tab:a'), outer.promise)
    holdInPlaceResumeUntilSettled(isLiveUnless(false), startupFor('tab:a'), inner.promise)
    expect(isPaneResumingInPlace('tab:a')).toBe(true)
    inner.reject()
    await inner.promise.catch(() => undefined)
    expect(isPaneResumingInPlace('tab:a')).toBe(true)
    outer.resolve()
    await outer.promise
    expect(isPaneResumingInPlace('tab:a')).toBe(false)
  })

  it('holds nothing for a start not resuming a record, or once the pane is disposed', () => {
    const pending = deferred()
    holdInPlaceResumeUntilSettled(isLiveUnless(false), null, pending.promise)
    holdInPlaceResumeUntilSettled(isLiveUnless(true), startupFor('tab:b'), pending.promise)
    expect(isPaneResumingInPlace('tab:b')).toBe(false)
    pending.resolve()
  })
})
