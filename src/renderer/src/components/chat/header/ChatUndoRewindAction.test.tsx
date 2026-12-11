// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  structuredAgentSessionHostKey: () => 'local',
  useStructuredAgentSessionHostCapabilityState: () => 'supported'
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/store', () => ({ useAppStore: {} }))

import { ChatUndoRewindAction } from './ChatUndoRewindAction'

const target: RuntimeClientTarget = { kind: 'local' }

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

it('does not dispatch Undo when a legacy status cannot say whether it restores files', async () => {
  rpc.mockResolvedValueOnce({ ok: true, operationId: 'rewind-1' })
  render(<ChatUndoRewindAction target={target} sessionId="chat" epoch="epoch" busy={false} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Undo chat rewind' }))

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Quirky couldn't confirm which workspace files this chat uses."
    )
  )
  expect(confirm).not.toHaveBeenCalled()
  expect(rpc.mock.calls.map(([, , params]) => params)).toEqual([
    { sessionId: 'chat', action: 'status' }
  ])
})
