import { describe, expect, it } from 'vitest'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'
import { MERCURY_PROFILE_METHODS } from './mercury-profiles'

const destination = { provider: 'custom', endpoint: 'http://127.0.0.1:11434/v1' }
const cases = [
  { method: 'mercuryProfiles.models', params: { destination } },
  {
    method: 'mercuryProfiles.connect',
    params: {
      connection: {
        ...destination,
        model: 'llama3.2',
        protocol: 'chat',
        billing: { kind: 'flat' }
      },
      revision: 0,
      consent: true,
      shareHistory: false
    }
  },
  { method: 'mercuryProfiles.disconnect', params: { destination, revision: 0 } },
  { method: 'mercuryProfiles.accounts', params: { provider: 'openai-codex' } },
  { method: 'mercuryProfiles.beginLogin', params: { provider: 'nous' } },
  { method: 'mercuryProfiles.finishLogin', params: { id: 'login' } },
  { method: 'mercuryProfiles.cancelLogin', params: { id: 'login' } }
]

it('lets the local desktop reach the profile service even though IPC declares a runtime client', async () => {
  const dispatcher = new RpcDispatcher({
    runtime: new QuirkyRuntimeService(),
    methods: MERCURY_PROFILE_METHODS
  })
  const response = await dispatcher.dispatch(
    {
      id: 'desktop-ipc',
      authToken: 'desktop-ipc',
      method: 'mercuryProfiles.models',
      params: { destination }
    },
    { caller: DESKTOP_RPC_CALLER, clientKind: 'runtime', clientId: 'desktop-renderer' }
  )
  expect(response).toMatchObject({ ok: false, error: { code: 'unavailable' } })
})

describe.each<[string, RpcDispatchStreamingOptions]>([
  ['a local script', {}],
  [
    'a paired phone',
    { pairedDeviceId: 'phone', clientKind: 'mobile', callerScope: { kind: 'mobile' } }
  ],
  ['a paired runtime', { pairedDeviceId: 'desktop', clientKind: 'runtime' }]
])('Avatar provider access from %s', (_source, transport) => {
  it.each(cases)(
    'rejects $method before account or endpoint access',
    async ({ method, params }) => {
      const dispatcher = new RpcDispatcher({
        runtime: new QuirkyRuntimeService(),
        methods: MERCURY_PROFILE_METHODS
      })
      const response = await dispatcher.dispatch(
        { id: 'rpc_1', authToken: 'token', method, params },
        transport
      )
      expect(response).toMatchObject({
        ok: false,
        error: { code: transport.callerScope?.kind === 'mobile' ? 'forbidden' : 'unauthorized' }
      })
    }
  )
})
