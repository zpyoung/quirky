import { act, useEffect } from 'react'
import { expect, it, vi } from 'vitest'
import { createFakeRpcClient, rpcSuccess } from '../mobile-web-shell/bridge-host-test-fakes'
import { mountHookAsync } from '../test-support/mounted-react'
import { useMobileSourceControlLoaders } from './use-mobile-source-control-loaders'

const focus = vi.hoisted(() => ({ current: true }))
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void) =>
    useEffect(() => {
      if (focus.current) {
        effect()
      }
    }, [effect, focus.current])
}))

it('refreshes the staging area when returning from review without remounting the screen', async () => {
  const client = createFakeRpcClient()
  const clearError = () => {}
  const statusRequests = () => client.requests.filter((request) => request.method === 'git.status')
  const screen = await mountHookAsync(
    () =>
      useMobileSourceControlLoaders({
        client,
        connState: 'connected',
        statusIdentityKey: 'host:wt',
        worktreeId: 'wt',
        setActionError: clearError
      }),
    undefined
  )
  async function resolveStatus(area: string) {
    const request = statusRequests().at(-1)
    if (!request) {
      throw new Error('Expected status refresh')
    }
    await act(async () =>
      request.resolve(
        rpcSuccess('status', { entries: [{ path: 'app.ts', status: 'modified', area }] })
      )
    )
    expect(screen.current.screenState).toMatchObject({
      kind: 'ready',
      status: { entries: [{ area }] }
    })
  }

  await resolveStatus('unstaged')
  focus.current = false
  await screen.rerenderAsync(undefined)
  const beforeReturn = statusRequests().length
  focus.current = true
  await screen.rerenderAsync(undefined)
  expect(statusRequests()).toHaveLength(beforeReturn + 1)
  await resolveStatus('staged')
})
