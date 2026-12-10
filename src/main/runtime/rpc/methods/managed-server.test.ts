import '../unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import {
  registerManagedServerActions,
  type ManagedServerActions
} from '../../managed-server-actions-registry'
import { RpcDispatcher } from '../dispatcher'
import type { RpcRequest } from '../core'
import { MANAGED_SERVER_METHODS } from './managed-server'

function request(method: string, params?: unknown): RpcRequest {
  return { id: 'managed-1', authToken: 'token', method, params }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read no runtime member; only the reply envelope needs getRuntimeId.
const RUNTIME = { getRuntimeId: () => 'runtime-1' } as unknown as QuirkyRuntimeService

function dispatcher(): RpcDispatcher {
  return new RpcDispatcher({ runtime: RUNTIME, methods: MANAGED_SERVER_METHODS })
}

function actions(): ManagedServerActions {
  return {
    list: vi.fn(() => [{ id: 'server-id', name: 'Build box' }]),
    status: vi.fn(),
    update: vi.fn(async () => ({
      outcome: 'deferred' as const,
      candidateVersion: '2',
      code: 'c',
      reason: 'r'
    })),
    rollback: vi.fn(),
    recover: vi.fn(async () => ({ outcome: 'none' as const })),
    stop: vi.fn(async () => ({
      outcome: 'refused' as const,
      verdict: 'live' as const,
      code: 'c',
      reason: 'r'
    })),
    cancelStop: vi.fn(),
    forget: vi.fn(async () => ({
      outcome: 'forgotten' as const,
      verdict: 'unverifiable' as const,
      environmentId: 'env-1',
      sshTargetId: 'ssh-1'
    })),
    forgetRedundant: vi.fn()
  }
}

afterEach(() => registerManagedServerActions(null))

describe('managed server RPC', () => {
  it('requires a local opt-in before a directly paired phone can update a server', async () => {
    let allowPairedPhoneUpdates = false
    const registered = actions()
    registerManagedServerActions(registered)
    const runtime = {
      getRuntimeId: () => 'runtime-1',
      requireStore: () => ({ getSettings: () => ({ allowPairedPhoneUpdates }) })
      // SAFETY: server mutation admission reads the local policy before dispatching through the registry.
    } as unknown as QuirkyRuntimeService
    const dispatch = new RpcDispatcher({ runtime, methods: MANAGED_SERVER_METHODS })
    const update = request('managedServer.update', { selector: 'server-id' })
    const phone = { clientKind: 'mobile', pairedDeviceId: 'phone-1' } as const
    await expect(dispatch.dispatch(update, phone)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    allowPairedPhoneUpdates = true
    await expect(
      dispatch.dispatch(update, { ...phone, pairedDeviceParentId: 'other-computer' })
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(registered.update).not.toHaveBeenCalled()
    await expect(dispatch.dispatch(update, phone)).resolves.toMatchObject({
      ok: true,
      result: { outcome: 'deferred' }
    })
    expect(registered.update).toHaveBeenCalledWith('server-id', false, undefined, false)
  })

  it('lists managed servers and refuses a phone update that would bypass terminal safety', async () => {
    const registered = actions()
    registerManagedServerActions(registered)
    const phone = { clientKind: 'mobile' } as const
    await expect(
      dispatcher().dispatch(request('managedServer.list'), phone)
    ).resolves.toMatchObject({
      ok: true,
      result: { servers: [{ id: 'server-id', name: 'Build box' }] }
    })
    await expect(
      dispatcher().dispatch(
        request('managedServer.update', {
          selector: 'server-id',
          force: true,
          endInProcessTerminals: true
        }),
        phone
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(registered.update).not.toHaveBeenCalled()
  })

  it('refuses where no desktop runtime registered the actions', async () => {
    const response = await dispatcher().dispatch(
      request('managedServer.stop', { selector: 'build-box' })
    )
    expect(response).toMatchObject({ ok: false })
  })

  it('forwards to the same actions the settings run', async () => {
    const registered = actions()
    registerManagedServerActions(registered)
    await expect(
      dispatcher().dispatch(request('managedServer.stop', { selector: 'build-box' }))
    ).resolves.toMatchObject({ ok: true, result: { outcome: 'refused' } })
    expect(registered.stop).toHaveBeenCalledWith('build-box')

    await dispatcher().dispatch(request('managedServer.update', { selector: 'build-box' }))
    expect(registered.update).toHaveBeenCalledWith('build-box', false, undefined, false)
    await dispatcher().dispatch(
      request('managedServer.update', { selector: 'build-box', force: true })
    )
    expect(registered.update).toHaveBeenLastCalledWith('build-box', true, undefined, false)

    await dispatcher().dispatch(request('managedServer.forget', { selector: 'build-box' }))
    expect(registered.forget).toHaveBeenCalledWith('build-box')
    expect(registered.stop).toHaveBeenCalledTimes(1)
  })

  it('rejects a missing selector before reaching an action', async () => {
    const registered = actions()
    registerManagedServerActions(registered)
    const response = await dispatcher().dispatch(request('managedServer.recover', {}))
    expect(response).toMatchObject({ ok: false })
    expect(registered.recover).not.toHaveBeenCalled()
  })

  it('passes the confirmed changed-state restore through to recover', async () => {
    const registered = actions()
    registerManagedServerActions(registered)
    await dispatcher().dispatch(
      request('managedServer.recover', { selector: 'build-box', acceptChangedState: true })
    )
    expect(registered.recover).toHaveBeenLastCalledWith('build-box', true)
    await dispatcher().dispatch(request('managedServer.recover', { selector: 'build-box' }))
    expect(registered.recover).toHaveBeenLastCalledWith('build-box', false)
  })
})
