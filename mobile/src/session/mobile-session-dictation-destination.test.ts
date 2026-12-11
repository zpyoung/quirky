import { expect, it } from 'vitest'
import { createFakeRpcClient, rpcSuccess } from '../mobile-web-shell/bridge-host-test-fakes'
import { mobileSessionDictationDestination } from './mobile-session-dictation-destination'

it.each([true, false])(
  'uses the captured terminal without submitting input (accepted=%s)',
  async (accepted) => {
    const client = createFakeRpcClient()
    const captured = mobileSessionDictationDestination(
      { field: 'live', handle: 'capture-terminal' },
      {
        hostId: 'computer',
        worktreeId: 'checkout',
        worktreeName: undefined,
        executionHost: undefined,
        activeSessionTab: null,
        client
      }
    )

    const inserted = captured.insertAway('git status')
    const request = client.requests[0]
    expect(request?.method).toBe('terminal.send')
    expect(request?.args[1]).toEqual({
      terminal: 'capture-terminal',
      text: 'git status',
      enter: false
    })
    request?.resolve(rpcSuccess('input', { send: { accepted } }))
    expect(await inserted).toBe(accepted)
  }
)
