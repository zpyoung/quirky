import { sha256 } from '@noble/hashes/sha256'
import { vi } from 'vitest'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { MobilePushToken } from './push-token'

// This runs inside mock factories, so it must not import a module that a suite mocks.

export const IOS_TOKEN: MobilePushToken = {
  platform: 'ios',
  token: 'a'.repeat(64),
  apnsEnvironment: 'sandbox'
}

function desktopKey(fill: number) {
  const bytes = Buffer.alloc(32, fill)
  return {
    publicKeyB64: bytes.toString('base64'),
    // Derived independently of the module under test.
    fingerprint: Buffer.from(sha256(bytes)).toString('base64url').slice(0, 16)
  }
}

export const HOST_A = desktopKey(1)
export const HOST_B = desktopKey(2)

export const deviceStorage = new Map<string, string>()

/** AsyncStorage over `deviceStorage`, so a suite can read back and pre-seed what was persisted. */
export function deviceStorageStub() {
  return {
    default: {
      getItem: vi.fn(async (key: string) => deviceStorage.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        deviceStorage.set(key, value)
      })
    }
  }
}

type Answer = () => RpcResponse | Promise<RpcResponse>

/** A connected desktop answering the push RPCs; `answers` replaces the reply for a method. */
export function pushHostClient(
  capabilities: readonly string[],
  answers: Partial<Record<string, Answer>> = {}
) {
  const replies: Record<string, unknown> = {
    'status.get': { capabilities: [...capabilities] },
    'notifications.registerPush': { registered: true, registrationId: 'registration-1' },
    'notifications.unregisterPush': { unregistered: true }
  }
  const client = rpcTestClient((method) => answers[method]?.() ?? rpcOk(replies[method] ?? null))
  return {
    ...client,
    methods: () => client.sendRequest.mock.calls.map(([method]) => method),
    paramsOf: (wanted: string) =>
      client.sendRequest.mock.calls
        .filter(([method]) => method === wanted)
        .map(([, params]) => params)
  }
}

export function presentedPush(identifier: string, data: unknown) {
  return { request: { identifier, content: { data } } }
}
