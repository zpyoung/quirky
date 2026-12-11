// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type * as HostCapabilityModule from '@/runtime/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

const { confirm, rpc, toastError } = vi.hoisted(() => ({
  confirm: vi.fn(),
  rpc: vi.fn(),
  toastError: vi.fn()
}))
vi.mock('@/components/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => confirm
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/runtime/structured-agent-session-host-capability', async (importOriginal) => ({
  ...(await importOriginal<typeof HostCapabilityModule>()),
  useStructuredAgentSessionHostCapabilityState: () => 'supported'
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/store', () => ({ useAppStore: {} }))

import { ChatUndoRewindAction } from './ChatUndoRewindAction'

const target: RuntimeClientTarget = { kind: 'local' }
const otherHost: RuntimeClientTarget = { kind: 'environment', environmentId: 'other-owner' }
const cursor = { epoch: 'epoch', sequence: 12 }
const later = { ...cursor, sequence: 13 }
const available = { ok: true, operationId: 'rewind-1', fileRestore: null }
const unavailable = { ok: false, reason: 'undo-unavailable' }
const undoName = 'Undo chat rewind'
const expiry = 'Undo expired after new chat activity.'

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

it('does not dispatch Undo when a legacy status cannot say whether it restores files', async () => {
  rpc.mockResolvedValueOnce({ ok: true, operationId: 'rewind-1' })
  const { rerender } = render(
    <ChatUndoRewindAction target={target} sessionId="chat" cursor={cursor} busy={false} />
  )
  fireEvent.click(await screen.findByRole('button', { name: undoName }))

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Quirky couldn't confirm which workspace files this chat uses."
    )
  )
  expect(confirm).not.toHaveBeenCalled()
  expect(rpc.mock.calls.map(([, , params]) => params)).toEqual([
    { sessionId: 'chat', action: 'status' }
  ])
  rpc.mockResolvedValueOnce(unavailable)
  await act(() =>
    rerender(<ChatUndoRewindAction target={target} sessionId="chat" cursor={later} busy={false} />)
  )
  expect(screen.queryByRole('button', { name: undoName })).toBeNull()
  expect(screen.queryByText(expiry)).toBeNull()
})

it('explains a known Undo expiring on a later cursor without making it actionable', async () => {
  rpc.mockResolvedValueOnce({ ...available, statusCursor: cursor })
  const { rerender } = render(
    <ChatUndoRewindAction target={target} sessionId="chat" cursor={cursor} busy={false} />
  )
  expect(await screen.findByRole('button', { name: undoName })).toBeEnabled()
  expect(screen.queryByText(expiry)).toBeNull()

  rpc.mockResolvedValueOnce({ ...unavailable, statusCursor: later })
  rerender(<ChatUndoRewindAction target={target} sessionId="chat" cursor={later} busy={false} />)
  expect(await screen.findByText(expiry)).toBeVisible()
  expect(screen.queryByRole('button', { name: undoName })).toBeNull()
})

it.each([
  ['a different chat', target, 'other-chat', later, { ...unavailable, statusCursor: later }],
  ['a different runtime owner', otherHost, 'chat', later, { ...unavailable, statusCursor: later }],
  ['an older status route', target, 'chat', later, unavailable],
  [
    'an epoch replacement',
    target,
    'chat',
    { ...later, epoch: 'new' },
    {
      ...unavailable,
      statusCursor: { ...later, epoch: 'new' }
    }
  ]
] as const)('does not claim expiry on %s', async (_, nextTarget, nextChat, nextCursor, result) => {
  rpc.mockResolvedValueOnce({ ...available, statusCursor: cursor })
  const { rerender } = render(
    <ChatUndoRewindAction target={target} sessionId="chat" cursor={cursor} busy={false} />
  )
  expect(await screen.findByRole('button', { name: undoName })).toBeEnabled()
  rpc.mockResolvedValueOnce(result)
  await act(() =>
    rerender(
      <ChatUndoRewindAction
        target={nextTarget}
        sessionId={nextChat}
        cursor={nextCursor}
        busy={false}
      />
    )
  )
  expect(screen.queryByRole('button', { name: undoName })).toBeNull()
  expect(screen.queryByText(expiry)).toBeNull()
})
