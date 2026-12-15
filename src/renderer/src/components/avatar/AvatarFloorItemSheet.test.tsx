// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  return { callRuntimeRpc: vi.fn(), state }
})

vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: (...args: unknown[]) => mocks.callRuntimeRpc(...args)
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

import { AvatarFloorItemSheet } from './AvatarFloorItemSheet'
import { InAvatarChat, inboxItem } from './avatar-test-fixtures'

const ORIGINAL =
  'Gift cards are exempt in 3 of the 5 test states.\nProposing we drop gift-card tax from ACME-412.'

beforeEach(() => {
  mocks.callRuntimeRpc.mockReset()
  mocks.callRuntimeRpc.mockResolvedValue({ item: {} })
  Object.assign(mocks.state, {
    runtimeEnvironments: [{ id: 'env-1', name: 'build-box' }],
    pendingAsksByPaneKey: {},
    globalAsks: [],
    openHeimdallPage: vi.fn()
  })
})

afterEach(() => {
  cleanup()
})

describe('AvatarFloorItemSheet', () => {
  it('shows the floor reason, the original words verbatim, the summary and the choices', async () => {
    const refresh = vi.fn()
    const askedAt = Date.UTC(2026, 11, 5, 9, 51)
    render(
      <InAvatarChat refresh={refresh}>
        <AvatarFloorItemSheet
          item={inboxItem({
            createdAt: askedAt,
            kind: 'workstream-escalation',
            source: { kind: 'orchestrator', id: 'ACME-412', workstreamId: 'ws_1' },
            holdKey: 'wsdec:ws_1:dec_8',
            floor: 'scope-change',
            originalText: ORIGINAL,
            summary: 'Dropping it removes acceptance criterion 4.'
          })}
          onClose={vi.fn()}
        />
      </InAvatarChat>
    )
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Dropping it removes acceptance criterion 4.'
    )
    const askedTime = new Date(askedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    })
    expect(screen.getByTestId('avatar-floor-meta')).toHaveTextContent(
      `Workstream escalation · ws_1 · asked ${askedTime}`
    )
    expect(screen.getByTestId('avatar-floor-badge')).toHaveTextContent(
      'Always comes to you · changes scope'
    )
    expect(screen.getByTestId('avatar-floor-original').textContent).toBe(ORIGINAL)
    expect(screen.getByTestId('avatar-floor-summary')).toHaveTextContent(
      'Dropping it removes acceptance criterion 4.'
    )

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep it' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.answer', {
      itemId: 'itm_1',
      text: 'Keep it'
    })
  })

  it('answers a local decision with its own options', async () => {
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarFloorItemSheet
          item={inboxItem({
            kind: 'workstream-decision',
            source: { kind: 'orchestrator', id: 'dec_8', workstreamId: 'ws_1' },
            holdKey: 'wsdec:ws_1:dec_8',
            floor: 'scope-change',
            answerOptions: [
              { id: 'keep', label: 'Keep in scope' },
              { id: 'drop', label: 'Drop it' }
            ]
          })}
          onClose={vi.fn()}
        />
      </InAvatarChat>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Drop it' }))
    await waitFor(() =>
      expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.answer', {
        itemId: 'itm_1',
        optionId: 'drop'
      })
    )
  })

  it('offers only "Open on <host>" for a remote watcher approval its host must answer', () => {
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarFloorItemSheet
          item={inboxItem({
            kind: 'heimdall-approval',
            hostId: 'runtime:env-1',
            source: { kind: 'watcher', id: 'pr-418' },
            holdKey: 'heimdall:w_1:e_1',
            floor: 'approval'
          })}
          onClose={vi.fn()}
        />
      </InAvatarChat>
    )
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open on build-box' }))
    expect(mocks.state.openHeimdallPage).toHaveBeenCalled()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('shows a failed answer where you answered', async () => {
    mocks.callRuntimeRpc.mockRejectedValue(new Error('That question is no longer waiting.'))
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarFloorItemSheet item={inboxItem({ floor: 'irreversible' })} onClose={vi.fn()} />
      </InAvatarChat>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() =>
      expect(screen.getByTestId('decision-action-error')).toHaveTextContent(
        'That question is no longer waiting.'
      )
    )
  })
})
