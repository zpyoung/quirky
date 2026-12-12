// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'
import { chatFooterClockStart } from './turn-footer-clock'

const clock = vi.hoisted(() => ({ now: 0 }))
vi.mock('@/hooks/use-now', () => ({ useNow: () => clock.now }))

import { TurnFooter } from './TurnFooter'

const NOW = 1_800_000_000_000
const remote: RuntimeClientTarget = { kind: 'environment', environmentId: 'host-a' }
const local: RuntimeClientTarget = { kind: 'local' }

function env(target: RuntimeClientTarget, liveRun?: ChatTurnEnv['liveRun']): ChatTurnEnv {
  return {
    sessionId: 'session-1',
    target,
    roster: new Map(),
    rewind: undefined,
    answerableAskIds: new Set(),
    respond: async () => undefined,
    cancelAsk: () => {},
    markdown: { assets: undefined, onOpenLink: () => {} },
    onOpenPlan: undefined,
    onOpenVisual: undefined,
    onSendComments: undefined,
    hostServesV1ChatMethods: true,
    ...(liveRun ? { liveRun } : {})
  }
}

function footer(
  chatEnv: ChatTurnEnv,
  props: Partial<Parameters<typeof TurnFooter>[0]> = {}
): React.JSX.Element {
  return (
    <ChatTurnEnvContext.Provider value={chatEnv}>
      <TurnFooter
        ending="running"
        turnId="turn-1"
        recordedStartedAt={NOW - 3_600_000}
        durationMs={undefined}
        copyText={null}
        {...props}
      />
    </ChatTurnEnvContext.Provider>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  clock.now = NOW
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('a running turn footer on a remote chat', () => {
  it('counts from the live run start the host clock produced, not from the host stamp', () => {
    clock.now = NOW
    render(footer(env(remote, { turnId: 'turn-1', startedAt: NOW - 64_000 })))
    expect(screen.getByText('Working · 1m 04s')).toBeInTheDocument()
  })

  it('ignores a live run that belongs to another turn and counts from first sight', () => {
    const { rerender } = render(
      footer(env(remote, { turnId: 'other-turn', startedAt: NOW - 64_000 }))
    )
    expect(screen.getByText('Working · 0s')).toBeInTheDocument()
    clock.now = NOW + 5_000
    rerender(footer(env(remote, { turnId: 'other-turn', startedAt: NOW - 64_000 })))
    expect(screen.getByText('Working · 5s')).toBeInTheDocument()
  })

  it('never compares the host stamp with this clock when no live run is known', () => {
    render(footer(env(remote), { recordedStartedAt: NOW - 3_600_000 }))
    expect(screen.getByText('Working · 0s')).toBeInTheDocument()
  })

  it('shows no negative time when the live run start is ahead of this clock', () => {
    render(footer(env(remote, { turnId: 'turn-1', startedAt: NOW + 90_000 })))
    expect(screen.getByText('Working · 0s')).toBeInTheDocument()
  })

  it('moves forward with the shared clock', () => {
    const live = env(remote, { turnId: 'turn-1', startedAt: NOW - 64_000 })
    const { rerender } = render(footer(live))
    clock.now = NOW + 2_000
    rerender(footer(live))
    expect(screen.getByText('Working · 1m 06s')).toBeInTheDocument()
  })

  it('leaves a finished turn on its recorded duration however the clock moves', () => {
    const live = env(remote, { turnId: 'turn-1', startedAt: NOW - 64_000 })
    const { rerender } = render(footer(live, { ending: 'answer', durationMs: 12_000 }))
    expect(screen.getByText('Worked for 12s')).toBeInTheDocument()
    clock.now = NOW + 600_000
    rerender(footer(live, { ending: 'answer', durationMs: 12_000 }))
    expect(screen.getByText('Worked for 12s')).toBeInTheDocument()
  })
})

describe('a running turn footer on a local chat', () => {
  it('keeps counting from the recorded start, which is on this clock', () => {
    render(footer(env(local), { recordedStartedAt: NOW - 125_000 }))
    expect(screen.getByText('Working · 2m 05s')).toBeInTheDocument()
  })
})

describe('chatFooterClockStart', () => {
  const live = { turnId: 'turn-1', startedAt: 42 }

  it('prefers the matching live run, then the local recorded start, then nothing', () => {
    expect(
      chatFooterClockStart({
        turnId: 'turn-1',
        recordedStartedAt: 7,
        target: remote,
        liveRun: live
      })
    ).toBe(42)
    expect(
      chatFooterClockStart({ turnId: 'turn-2', recordedStartedAt: 7, target: local, liveRun: live })
    ).toBe(7)
    expect(
      chatFooterClockStart({ turnId: null, recordedStartedAt: 7, target: remote, liveRun: live })
    ).toBeNull()
    expect(
      chatFooterClockStart({
        turnId: 'turn-1',
        recordedStartedAt: 7,
        target: remote,
        liveRun: undefined
      })
    ).toBeNull()
  })
})
