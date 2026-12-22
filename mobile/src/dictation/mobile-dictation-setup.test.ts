import { describe, expect, it, vi } from 'vitest'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { isDictationSetupRequiredError, isSpeechlessServerError } from './mobile-dictation-errors'
import {
  dictationModelRowAction,
  deleteDictationModel,
  downloadDictationModel,
  fetchDictationSetup,
  isModelInFlight,
  setDictationConfig,
  type MobileSpeechModel
} from './mobile-dictation-setup'

const fail = (message: string) => rpcFail(message, 'x')
function malformedFailure(error: { code?: string; message?: string }): RpcResponse {
  return { id: 'r', ok: false, error, _meta: { runtimeId: 'rt' } } as unknown as RpcResponse
}

const setupWith = (enabled: boolean, selectedModelId = '', dictationMode = 'toggle') => ({
  enabled,
  selectedModelId,
  dictationMode,
  models: []
})

function model(overrides: Partial<MobileSpeechModel> = {}): MobileSpeechModel {
  return {
    id: 'm1',
    label: 'M1',
    provider: 'local',
    sizeBytes: 100,
    recommended: true,
    status: 'not-downloaded',
    progress: null,
    ...overrides
  }
}

// pin the phone locale so setup params don't depend on the CI machine's Intl default
vi.mock('../platform/speech/on-device-speech-locale', () => ({ phoneSpeechLocale: () => 'en-US' }))

describe('isDictationSetupRequiredError', () => {
  it('matches the setup-required error codes', () => {
    expect(isDictationSetupRequiredError('voice_dictation_disabled')).toBe(true)
    expect(isDictationSetupRequiredError('voice_model_not_selected')).toBe(true)
    expect(isDictationSetupRequiredError('voice_model_not_ready:not-downloaded')).toBe(true)
    expect(isDictationSetupRequiredError('dictation_already_active')).toBe(false)
    expect(isDictationSetupRequiredError('network down')).toBe(false)
  })
})

describe('rpc wrappers', () => {
  it.each([
    [
      'fetches setup',
      setupWith(false),
      fetchDictationSetup,
      'speech.models.list',
      { locale: 'en-US' }
    ],
    [
      'deletes a model and returns refreshed setup',
      setupWith(true),
      (client: Parameters<typeof deleteDictationModel>[0]) => deleteDictationModel(client, 'm1'),
      'speech.models.delete',
      { modelId: 'm1', locale: 'en-US' }
    ],
    [
      'sets config',
      setupWith(true, 'm1', 'hold'),
      (client: Parameters<typeof setDictationConfig>[0]) =>
        setDictationConfig(client, { enabled: true, modelId: 'm1' }),
      'speech.dictation.setup',
      { enabled: true, modelId: 'm1', locale: 'en-US' }
    ]
  ])('%s', async (_name, setup, call, method, params) => {
    const client = rpcTestClient([rpcOk(setup)])
    await expect(call(client)).resolves.toEqual(setup)
    expect(client.sendRequest.mock.calls[0]).toEqual([method, params])
  })

  it('retries the idempotent setup read once after logical-client cutover', async () => {
    const setup = setupWith(false)
    const sendRequest = vi
      .fn()
      .mockRejectedValueOnce(new LogicalClientCutoverError())
      .mockResolvedValueOnce(rpcOk(setup))

    await expect(fetchDictationSetup({ sendRequest })).resolves.toEqual(setup)
    expect(sendRequest).toHaveBeenCalledTimes(2)
    expect(sendRequest).toHaveBeenNthCalledWith(1, 'speech.models.list', { locale: 'en-US' })
    expect(sendRequest).toHaveBeenNthCalledWith(2, 'speech.models.list', { locale: 'en-US' })
  })

  it('does not retry unrelated setup-read failures', async () => {
    const sendRequest = vi.fn().mockRejectedValue(new Error('offline'))

    await expect(fetchDictationSetup({ sendRequest })).rejects.toThrow('offline')
    expect(sendRequest).toHaveBeenCalledOnce()
  })

  it('starts a download', async () => {
    const client = rpcTestClient([rpcOk({ started: true })])
    await downloadDictationModel(client, 'm1')
    expect(client.sendRequest.mock.calls[0]).toEqual(['speech.models.download', { modelId: 'm1' }])
  })

  const UPDATE_DESKTOP = 'Update the paired desktop Quirky app to use mobile voice settings.'

  it.each([
    ['surfaces RPC failures as errors', fail('disconnected'), 'disconnected'],
    [
      'maps legacy desktop denials to update guidance',
      rpcFail("Method 'speech.models.list' is not available to mobile clients", 'forbidden'),
      UPDATE_DESKTOP
    ],
    [
      'maps legacy desktop method-not-found failures to update guidance',
      rpcFail('Unknown method: speech.models.list', 'method_not_found'),
      UPDATE_DESKTOP
    ],
    [
      'maps a headless server with no speech to update guidance',
      rpcFail('speech_unavailable: this host has no speech services', 'runtime_error'),
      'Update Quirky on this server to use voice dictation.'
    ],
    [
      'keeps unrelated speech model failures specific',
      rpcFail('speech.models.list failed unexpectedly', 'internal_error'),
      'speech.models.list failed unexpectedly'
    ],
    [
      'falls back when runtime failures omit a message',
      malformedFailure({ code: 'internal_error' }),
      'Failed to load dictation models'
    ]
  ])('%s', async (_name, response, message) => {
    await expect(fetchDictationSetup(rpcTestClient([response]))).rejects.toThrow(message)
  })

  it('recognizes an old server refusing a dictation start', () => {
    expect(isSpeechlessServerError('speech_unavailable: this host has no speech services')).toBe(
      true
    )
    expect(isSpeechlessServerError('voice_dictation_disabled')).toBe(false)
  })
})

describe('dictationModelRowAction', () => {
  // a cloud-only host lists only OpenAI rows
  it('lets a ready cloud model be picked like a downloaded one', () => {
    const cloud = model({
      id: 'openai-gpt-4o-mini-transcribe',
      provider: 'openai',
      status: 'ready'
    })
    expect(dictationModelRowAction(cloud, '')).toBe('use')
    expect(dictationModelRowAction(cloud, cloud.id)).toBe('in-use')
  })

  it('asks for a key on the host when a cloud model is not ready', () => {
    const cloud = model({ provider: 'openai', status: 'not-downloaded' })
    expect(dictationModelRowAction(cloud, '')).toBe('needs-api-key')
  })

  it('keeps on-device rows downloadable until they are ready', () => {
    expect(dictationModelRowAction(model({ status: 'not-downloaded' }), '')).toBe('download')
    expect(dictationModelRowAction(model({ status: 'error' }), '')).toBe('download')
    expect(dictationModelRowAction(model({ status: 'downloading' }), '')).toBe('downloading')
    expect(dictationModelRowAction(model({ status: 'ready' }), 'm1')).toBe('in-use')
  })
})

describe('state helpers', () => {
  it('isModelInFlight covers downloading + extracting', () => {
    expect(isModelInFlight(model({ status: 'downloading' }))).toBe(true)
    expect(isModelInFlight(model({ status: 'extracting' }))).toBe(true)
    expect(isModelInFlight(model({ status: 'ready' }))).toBe(false)
  })
})
