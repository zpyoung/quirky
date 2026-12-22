import { act } from 'react'
import { describe, expect, it } from 'vitest'
import type { TerminalQuickCommand } from '../../../src/shared/terminal-quick-command-types'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import type { RpcResponse } from '../transport/types'
import type { TerminalQuickCommandMutation } from '../terminal/quick-commands'
import { useQuickCommands } from './use-quick-commands'

function command(id: string, label: string): TerminalQuickCommand {
  return {
    id,
    label,
    action: 'terminal-command',
    command: `echo ${id}`,
    appendEnter: true,
    scope: { type: 'global' }
  }
}

const FIRST = command('first', 'First')
const SECOND = command('second', 'Second')
const DELETE_FIRST: TerminalQuickCommandMutation = { type: 'delete', id: FIRST.id }
const DELETE_SECOND: TerminalQuickCommandMutation = { type: 'delete', id: SECOND.id }

function success(commands: TerminalQuickCommand[]): RpcResponse {
  return rpcOk({ terminalQuickCommands: commands })
}

function failure(message: string): RpcResponse {
  return rpcFail(message, 'internal_error')
}

function mount(client: RpcClient, enabled = true) {
  return mountHookAsync(useQuickCommands, { client, enabled })
}

type Hook = Awaited<ReturnType<typeof mount>>

async function settle(run: () => unknown): Promise<void> {
  await act(async () => {
    run()
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** Starts each mutation in the same tick, so later ones queue behind the first. */
async function persistAll(hook: Hook, ...mutations: TerminalQuickCommandMutation[]) {
  const persisted: Promise<boolean>[] = []
  await act(async () => {
    persisted.push(...mutations.map((mutation) => hook.current.persist(mutation)))
    await Promise.resolve()
  })
  return persisted
}

/** Loads at once; each update stays pending until the test answers it. */
function gatedClient(loaded: TerminalQuickCommand[]) {
  const first = deferredPromise<RpcResponse>()
  const second = deferredPromise<RpcResponse>()
  const updates = [first.promise, second.promise]
  const client = rpcTestClient((method) =>
    method === 'settings.getTerminalQuickCommands' ? success(loaded) : updates.shift()!
  )
  const sentUpdates = () => client.sendRequest.mock.calls.slice(1).map(([, params]) => params)
  return { client, first, second, sentUpdates }
}

describe('useQuickCommands', () => {
  it('does not fetch settings while the sheet is closed', async () => {
    const client = rpcTestClient([])
    const hook = await mount(client, false)

    expect(client.sendRequest).not.toHaveBeenCalled()
    expect(hook.current.ready).toBe(false)
  })

  it('replays the load after a connection-migration cutover', async () => {
    const client = rpcTestClient([success([FIRST])])
    client.sendRequest.mockRejectedValueOnce(new LogicalClientCutoverError())
    const hook = await mount(client)

    expect(client.sendRequest).toHaveBeenCalledTimes(2)
    expect(hook.current).toMatchObject({ commands: [FIRST], ready: true, error: null })
  })

  it.each([
    [
      'surfaces the cutover error once replays are exhausted',
      new LogicalClientCutoverError(),
      // Initial attempt + 5 replays, then give up rather than loop forever.
      6,
      'RPC interrupted by connection migration'
    ],
    ['does not replay non-cutover load failures', new Error('boom'), 1, 'boom']
  ])('%s', async (_name, rejection, sends, error) => {
    const client = rpcTestClient(() => Promise.reject(rejection))
    const hook = await mount(client)

    expect(client.sendRequest).toHaveBeenCalledTimes(sends)
    expect(hook.current).toMatchObject({ ready: false, error })
  })

  it('stops replaying a cutover-interrupted load after the sheet closes', async () => {
    const load = deferredPromise<RpcResponse>()
    const client = rpcTestClient(() => load.promise)
    const hook = await mount(client)

    await settle(() => hook.rerender({ client, enabled: false }))
    await settle(() => load.reject(new LogicalClientCutoverError()))

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'keeps mutations disabled when the remote list could not be loaded',
      failure('load failed'),
      'load failed'
    ],
    [
      'keeps mutations disabled when a successful load has a malformed list',
      rpcOk({}),
      'Failed to load quick commands'
    ]
  ])('%s', async (_name, reply, error) => {
    const client = rpcTestClient([reply])
    const hook = await mount(client)

    await act(async () => {
      expect(await hook.current.persist(DELETE_FIRST)).toBe(false)
    })

    expect(hook.current).toMatchObject({ ready: false, error })
    expect(client.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('keeps a later queued mutation after an earlier mutation fails', async () => {
    const { client, first, second, sentUpdates } = gatedClient([FIRST, SECOND])
    const hook = await mount(client)
    expect(hook.current.commands).toEqual([FIRST, SECOND])

    const [firstPersist, secondPersist] = await persistAll(hook, DELETE_FIRST, DELETE_SECOND)

    expect(hook.current.commands).toEqual([])
    expect(sentUpdates()).toEqual([{ mutation: DELETE_FIRST }])

    await settle(() => first.resolve(failure('first failed')))
    expect(sentUpdates()).toEqual([{ mutation: DELETE_FIRST }, { mutation: DELETE_SECOND }])
    expect(hook.current.commands).toEqual([FIRST])

    await act(async () => {
      second.resolve(success([FIRST]))
      await Promise.all([firstPersist, secondPersist])
    })
    expect(await firstPersist).toBe(false)
    expect(await secondPersist).toBe(true)
    expect(hook.current).toMatchObject({ commands: [FIRST], error: null })
  })

  it('adopts the latest server-normalized list between queued mutations', async () => {
    const normalizedFirst = { ...FIRST, label: 'Server normalized' }
    const upsert: TerminalQuickCommandMutation = {
      type: 'upsert',
      command: { ...FIRST, label: 'Local label' }
    }
    const { client, first, second, sentUpdates } = gatedClient([FIRST, SECOND])
    const hook = await mount(client)

    const persisted = await persistAll(hook, upsert, DELETE_SECOND)

    expect(sentUpdates()[0]).toEqual({ mutation: upsert })
    await settle(() => first.resolve(success([normalizedFirst, SECOND])))
    expect(sentUpdates()[1]).toEqual({ mutation: DELETE_SECOND })

    await act(async () => {
      second.resolve(success([normalizedFirst]))
      await Promise.all(persisted)
    })
    expect(hook.current.commands).toEqual([normalizedFirst])
  })

  it('preserves unrelated commands added by another client while the sheet is open', async () => {
    const edited = { ...FIRST, label: 'Edited on mobile' }
    // The host applies the targeted upsert to a list that desktop changed.
    const client = rpcTestClient([success([FIRST]), success([edited, SECOND])])
    const hook = await mount(client)

    await act(async () => {
      await hook.current.persist({ type: 'upsert', command: edited })
    })

    expect(client.sendRequest).toHaveBeenLastCalledWith('settings.updateTerminalQuickCommands', {
      mutation: { type: 'upsert', command: edited }
    })
    expect(hook.current.commands).toEqual([edited, SECOND])
  })

  it('isolates an old client mutation from a replacement client', async () => {
    const { client: oldClient, first } = gatedClient([FIRST])
    const newClient = rpcTestClient(() => success([SECOND]))
    const hook = await mount(oldClient)
    let persisted: Promise<boolean> | undefined
    await act(async () => {
      persisted = hook.current.persist(DELETE_FIRST)
      await Promise.resolve()
      hook.rerender({ client: newClient, enabled: true })
      await Promise.resolve()
    })

    expect(newClient.sendRequest).toHaveBeenCalledWith('settings.getTerminalQuickCommands')
    expect(hook.current.commands).toEqual([SECOND])

    await act(async () => {
      first.resolve(success([]))
      await persisted
    })
    expect(hook.current.commands).toEqual([SECOND])
  })

  it.each([
    [
      'rolls back the latest optimistic mutation when persistence fails',
      failure('save failed'),
      'save failed'
    ],
    [
      'rolls back when a successful update has a malformed authoritative list',
      rpcOk({}),
      'Failed to save quick command'
    ]
  ])('%s', async (_name, reply, error) => {
    const hook = await mount(rpcTestClient([success([FIRST]), reply]))

    await act(async () => {
      expect(await hook.current.persist(DELETE_FIRST)).toBe(false)
    })

    expect(hook.current).toMatchObject({ commands: [FIRST], error })
  })

  it('waits for an in-flight save before reloading after reopen', async () => {
    const update = deferredPromise<RpcResponse>()
    let loadCount = 0
    const client = rpcTestClient((method) => {
      if (method === 'settings.updateTerminalQuickCommands') {
        return update.promise
      }
      loadCount += 1
      return success(loadCount === 1 ? [FIRST] : [])
    })
    const hook = await mount(client)

    const [persisted] = await persistAll(hook, DELETE_FIRST)
    await settle(() => hook.rerender({ client, enabled: false }))
    await settle(() => hook.rerender({ client, enabled: true }))
    expect(loadCount).toBe(1)

    await act(async () => {
      update.resolve(success([]))
      await persisted
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(loadCount).toBe(2)
    expect(hook.current).toMatchObject({ commands: [], ready: true })
  })

  it('rolls back to the confirmed list when consecutive queued mutations fail', async () => {
    const { client, first, second } = gatedClient([FIRST, SECOND])
    const hook = await mount(client)

    const persisted = await persistAll(hook, DELETE_FIRST, DELETE_SECOND)

    await act(async () => {
      first.resolve(failure('first failed'))
      await Promise.resolve()
      await Promise.resolve()
      second.resolve(failure('second failed'))
      await Promise.all(persisted)
    })

    expect(hook.current).toMatchObject({ commands: [FIRST, SECOND], error: 'second failed' })
  })
})
