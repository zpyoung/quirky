// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'
import { avatarFloorPaneKey } from '../../../../shared/avatar/avatar-floor-pane-key'
import { GlobalAskPrompt } from './GlobalAskPrompt'

const initialState = useAppStore.getState()

function response(committed: boolean): RuntimeRpcResponse<{ committed: boolean }> {
  return { id: 'req-1', ok: true, result: { committed }, _meta: { runtimeId: 'rt' } }
}

function renderConfirmation(paneKey: string | null) {
  const entry = {
    askId: 'ask-1',
    paneKey,
    status: 'registered' as const,
    partial: {},
    spec: {
      questions: [
        {
          id: 'allow',
          type: 'confirm' as const,
          question: 'Remove the sound effects worktree?',
          required: true
        }
      ]
    }
  }
  useAppStore.setState({
    globalAsks: paneKey === null ? [entry] : [],
    pendingAsksByPaneKey: paneKey === null ? {} : { [paneKey]: [entry] }
  })
  return render(<GlobalAskPrompt />)
}

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GlobalAskPrompt answer delivery', () => {
  it.each([null, avatarFloorPaneKey('avatar-session')])(
    'shows a rejected answer and keeps Yes selected for retry on %s',
    async (paneKey) => {
      const call = vi
        .fn()
        .mockResolvedValueOnce({
          id: 'req-1',
          ok: false,
          error: { code: 'unauthorized', message: 'This client cannot verify the approval.' },
          _meta: { runtimeId: 'rt' }
        })
        .mockResolvedValueOnce(response(true))
      vi.stubGlobal('api', { runtime: { call } })
      vi.spyOn(console, 'error').mockImplementation(() => {})
      renderConfirmation(paneKey)
      fireEvent.click(screen.getByRole('button', { name: 'Yes' }))

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
      })

      expect(screen.getByRole('alert')).toHaveTextContent('This client cannot verify the approval.')
      expect(screen.getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled()

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
      })

      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(call).toHaveBeenLastCalledWith({
        method: 'ask.answer',
        params: {
          askId: 'ask-1',
          answers: { allow: { value: true, source: 'input' } },
          skipped: []
        }
      })
      expect(call).toHaveBeenCalledTimes(2)
    }
  )

  it('reports a question closed elsewhere instead of silently doing nothing', async () => {
    vi.stubGlobal('api', { runtime: { call: vi.fn().mockResolvedValue(response(false)) } })
    renderConfirmation(null)
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    })

    expect(screen.getByRole('alert')).toHaveTextContent('already answered or closed elsewhere')
  })

  it('disables both actions while delivering and shows a transport failure without losing the draft', async () => {
    let rejectCall: (reason: Error) => void = () => {}
    const pending = new Promise<never>((_resolve, reject) => {
      rejectCall = reject
    })
    const call = vi.fn(() => pending)
    vi.stubGlobal('api', { runtime: { call } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    renderConfirmation(null)
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    expect(screen.getByRole('button', { name: 'Submitting…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Submitting…' }))
    expect(call).toHaveBeenCalledTimes(1)

    await act(async () => rejectCall(new Error('Connection lost.')))

    expect(screen.getByRole('alert')).toHaveTextContent('Connection lost.')
    expect(screen.getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
