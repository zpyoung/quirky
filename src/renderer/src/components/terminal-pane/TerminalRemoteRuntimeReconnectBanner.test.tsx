// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../shared/runtime-host-status'
import {
  DelayedRemoteRuntimeReconnectBanner,
  REMOTE_RUNTIME_RECOVERY_BANNER_DELAY_MS,
  TerminalRemoteRuntimeReconnectBanner
} from './TerminalRemoteRuntimeReconnectBanner'

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key] ?? ''))
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('TerminalRemoteRuntimeReconnectBanner', () => {
  it('shows quiet bounded automatic recovery without a manual action', () => {
    render(<TerminalRemoteRuntimeReconnectBanner phase="backoff" onReconnect={vi.fn()} />)

    expect(screen.getByText('Reconnecting to remote runtime')).toBeInTheDocument()
    expect(screen.getByText(/retrying automatically/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('offers one explicit reconnect action after automatic recovery stops', async () => {
    const onReconnect = vi.fn()
    const user = userEvent.setup()
    render(<TerminalRemoteRuntimeReconnectBanner phase="disconnected" onReconnect={onReconnect} />)

    expect(screen.getByText('Remote runtime disconnected')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(onReconnect).toHaveBeenCalledOnce()
  })

  it('says the host refused this computer instead of spinning, even mid-recovery', async () => {
    const onReconnect = vi.fn()
    const user = userEvent.setup()
    render(
      <TerminalRemoteRuntimeReconnectBanner
        phase="backoff"
        onReconnect={onReconnect}
        pairingRefused
      />
    )

    expect(screen.getByText('This host no longer accepts this computer')).toBeInTheDocument()
    expect(screen.getByText(/couldn't pair with it again over SSH/)).toBeInTheDocument()
    expect(screen.queryByText('Reconnecting to remote runtime')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(onReconnect).toHaveBeenCalledOnce()
  })
})

it('offers Reconnect to a parked pane without claiming to retry', () => {
  render(
    <TerminalRemoteRuntimeReconnectBanner
      phase="backoff"
      onReconnect={vi.fn()}
      waiting
      hostLabel="Studio"
    />
  )
  expect(screen.getByText('Waiting for the server')).toBeInTheDocument()
  expect(screen.getByText('Studio')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument()
  expect(screen.queryByText(/retrying automatically/)).not.toBeInTheDocument()
})

describe('DelayedRemoteRuntimeReconnectBanner', () => {
  it('keeps a brief resubscribe from flashing the retrying banner', () => {
    vi.useFakeTimers()
    const { rerender } = render(
      <DelayedRemoteRuntimeReconnectBanner phase="backoff" onReconnect={vi.fn()} />
    )
    act(() => vi.advanceTimersByTime(REMOTE_RUNTIME_RECOVERY_BANNER_DELAY_MS - 1))
    rerender(<DelayedRemoteRuntimeReconnectBanner phase="recovering" onReconnect={vi.fn()} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByText('Reconnecting to remote runtime')).toBeInTheDocument()
  })

  it('shows a stopped recovery at once and keeps it up through a manual reconnect', () => {
    vi.useFakeTimers()
    const { rerender } = render(
      <DelayedRemoteRuntimeReconnectBanner phase="disconnected" onReconnect={vi.fn()} />
    )
    expect(screen.getByText('Remote runtime disconnected')).toBeInTheDocument()

    act(() => vi.advanceTimersByTime(2_000))
    rerender(<DelayedRemoteRuntimeReconnectBanner phase="recovering" onReconnect={vi.fn()} />)
    expect(screen.getByText('Reconnecting to remote runtime')).toBeInTheDocument()
    expect(screen.getByText('Down for 2 sec')).toBeInTheDocument()
  })

  it('lets only one visible pane speak during a proven server outage and the recovery hold', () => {
    vi.useFakeTimers()
    const environmentId = 'server-reconnect-notice'
    const previous = useAppStore.getState().runtimeStatusByEnvironmentId
    const setTransport = (transport: 'disconnected' | 'ready') => {
      useAppStore.setState({
        runtimeStatusByEnvironmentId: new Map(previous).set(
          environmentId,
          runtimeEnvironmentStatusFromSnapshot({
            environmentId,
            pairingRevision: 1,
            sequence: transport === 'ready' ? 2 : 1,
            checkedAt: Date.now(),
            status: null,
            verification: 'unavailable',
            transport
          })
        )
      })
    }
    setTransport('disconnected')
    const retry = vi.fn()
    const panes = (firstPhase: 'backoff' | null) => (
      <>
        <DelayedRemoteRuntimeReconnectBanner
          phase={firstPhase}
          attachmentConfirmed={firstPhase === null}
          environmentId={environmentId}
          onReconnect={retry}
        />
        <DelayedRemoteRuntimeReconnectBanner
          phase="backoff"
          environmentId={environmentId}
          onReconnect={retry}
          cause="stalled"
        />
      </>
    )
    const view = render(panes('backoff'))
    try {
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      act(() => vi.advanceTimersByTime(5_000))
      expect(screen.getAllByRole('status')).toHaveLength(1)
      expect(screen.getByText('Down for 5 sec')).toBeInTheDocument()
      act(() => setTransport('ready'))
      expect(screen.queryByText('Reconnected')).not.toBeInTheDocument()
      expect(screen.getByText('Down for 5 sec')).toBeInTheDocument()
      view.rerender(panes(null))
      expect(screen.getByText('Reconnected')).toBeInTheDocument()
      expect(screen.queryByText(/stopped responding/)).not.toBeInTheDocument()
      act(() => vi.advanceTimersByTime(2_000))
      expect(screen.getByText(/stopped responding/)).toBeInTheDocument()
    } finally {
      view.unmount()
      useAppStore.setState({ runtimeStatusByEnvironmentId: previous })
      vi.runOnlyPendingTimers()
    }
  })
})

it('keeps a completed short retry quiet and gives the next outage its own elapsed time', () => {
  vi.useFakeTimers()
  const retry = vi.fn()
  const view = render(<DelayedRemoteRuntimeReconnectBanner phase="backoff" onReconnect={retry} />)
  act(() => vi.advanceTimersByTime(4_999))
  view.rerender(
    <DelayedRemoteRuntimeReconnectBanner phase={null} onReconnect={retry} attachmentConfirmed />
  )
  act(() => vi.advanceTimersByTime(1_001))
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  view.rerender(<DelayedRemoteRuntimeReconnectBanner phase="disconnected" onReconnect={retry} />)
  expect(screen.getByText('Down for 0 sec')).toBeInTheDocument()
  expect(retry).not.toHaveBeenCalled()
})

it('uses only server settings when a replacement supersedes a retry and sign-in', async () => {
  const retry = vi.fn()
  const settings = vi.fn()
  render(
    <DelayedRemoteRuntimeReconnectBanner
      phase="backoff"
      onReconnect={retry}
      pairingRefused
      awaitingSignIn
      onOpenReplacedServerSettings={settings}
    />
  )
  expect(screen.queryByRole('button', { name: /reconnect|sign in/i })).not.toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open server settings' }))
  expect(settings).toHaveBeenCalledOnce()
  expect(retry).not.toHaveBeenCalled()
})

describe('SSH sign-in wait', () => {
  it.each(['backoff', 'disconnected'] as const)(
    'shows the sign-in wait at once during %s, never the runtime-lost copy',
    async (phase) => {
      const onReconnect = vi.fn()
      const user = userEvent.setup()
      render(
        <DelayedRemoteRuntimeReconnectBanner
          phase={phase}
          onReconnect={onReconnect}
          awaitingSignIn
        />
      )

      expect(screen.getByText('Waiting for SSH sign-in')).toBeInTheDocument()
      expect(screen.queryByText(/Remote runtime disconnected|Reconnecting/)).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Sign in' }))
      expect(onReconnect).toHaveBeenCalledOnce()
    }
  )
})
