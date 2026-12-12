import { translate, type Translate } from '../i18n/mobile-i18n'
import type { UnvalidatedRpcRequestPort } from '../transport/unvalidated-rpc-request-port'
import type { RpcResponse } from '../transport/types'
import { interpretOrThrowRefusalMessage } from '../transport/rpc-refusal-message'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import {
  dictationConfigWrite,
  dictationModelDelete,
  dictationModelDownload,
  dictationSetupRead
} from './mobile-dictation-model-operations'
import { phoneSpeechLocale } from '../platform/speech/on-device-speech-locale'
import type { MobileSpeechModelReply, MobileSpeechSetupReply } from './dictation-reply-schema'
import { isSpeechlessServerError, speechlessServerMessage } from './mobile-dictation-errors'

// Expose the reader’s salvaged shape; guarded members need not satisfy the host’s full setup type.
export type MobileSpeechSetup = MobileSpeechSetupReply
export type MobileSpeechModel = MobileSpeechModelReply

// Older runtimes predate models.list; show upgrade guidance. Keep the raw refusal because guidance needs both code and message.
function isLegacyDesktopSpeechSetupReply(reply: RpcResponse): boolean {
  if (reply.ok) {
    return false
  }
  const message = reply.error?.message ?? ''
  return (
    message.includes('speech.models.list') &&
    (reply.error?.code === 'method_not_found' ||
      message.includes('not available to mobile clients'))
  )
}

/** A setup read only a newer Quirky on the computer, or on the server it reaches, can answer. Its
 *  message is the old sentence, for a screen that doesn't show the shared update notice. */
export class DictationHostUpdateError extends Error {}

function isSpeechlessServerReply(reply: RpcResponse): boolean {
  return !reply.ok && isSpeechlessServerError(reply.error?.message ?? '')
}

/** `worktreeId` asks for that repo's dictionary terms too. */
export async function fetchDictationSetup(
  client: UnvalidatedRpcRequestPort,
  worktreeId?: string
): Promise<MobileSpeechSetup> {
  const reply = await requestDictationSetupReply(client, {
    ...(worktreeId ? { worktreeId } : {}),
    locale: phoneSpeechLocale()
  })
  if (isLegacyDesktopSpeechSetupReply(reply)) {
    throw new DictationHostUpdateError(
      translate(
        'dictation.setup.desktopUpdateRequired',
        'Update the paired desktop Quirky app to use mobile voice settings.'
      )
    )
  }
  if (isSpeechlessServerReply(reply)) {
    throw new DictationHostUpdateError(speechlessServerMessage(translate))
  }
  return interpretOrThrowRefusalMessage(
    () => dictationSetupRead.interpret(reply),
    translate('dictation.setup.loadFailed', 'Failed to load dictation models')
  )
}

async function requestDictationSetupReply(
  client: UnvalidatedRpcRequestPort,
  params: { worktreeId?: string; locale: string | undefined }
): Promise<RpcResponse> {
  try {
    return await dictationSetupRead.request(client, params)
  } catch (error) {
    if (!(error instanceof LogicalClientCutoverError)) {
      throw error
    }
    // Replay this read on authenticated replacement; mutations must surface cutover to avoid replaying unknown commits.
    return dictationSetupRead.request(client, params)
  }
}

export async function downloadDictationModel(
  client: UnvalidatedRpcRequestPort,
  modelId: string
): Promise<void> {
  const reply = await dictationModelDownload.request(client, { modelId })
  interpretOrThrowRefusalMessage(
    () => dictationModelDownload.interpret(reply),
    translate('dictation.setup.downloadFailed', 'Failed to start download')
  )
}

export async function deleteDictationModel(
  client: UnvalidatedRpcRequestPort,
  modelId: string
): Promise<MobileSpeechSetup> {
  const reply = await dictationModelDelete.request(client, {
    modelId,
    locale: phoneSpeechLocale()
  })
  return interpretOrThrowRefusalMessage(
    () => dictationModelDelete.interpret(reply),
    translate('dictation.setup.deleteFailed', 'Failed to delete model')
  )
}

export async function setDictationConfig(
  client: UnvalidatedRpcRequestPort,
  params: {
    enabled?: boolean
    modelId?: string
    dictationMode?: 'toggle' | 'hold'
    dictationHoldToRecord?: boolean
  }
): Promise<MobileSpeechSetup> {
  const reply = await dictationConfigWrite.request(client, {
    ...params,
    locale: phoneSpeechLocale()
  })
  return interpretOrThrowRefusalMessage(
    () => dictationConfigWrite.interpret(reply),
    translate('dictation.setup.updateFailed', 'Failed to update dictation settings')
  )
}

export function isModelInFlight(model: MobileSpeechModel): boolean {
  return model.status === 'downloading' || model.status === 'extracting'
}

// Hide the mic only when dictation was turned off with a model chosen; with none chosen a tap explains setup.
export function dictationMicHidden(setup: MobileSpeechSetup): boolean {
  return setup.enabled === false && setup.selectedModelId !== ''
}

// Mirror the host's start refusals on what it reported; absent fields or an uncatalogued (user) model stay the host's call.
export function dictationNeedsSetup(setup: MobileSpeechSetup): boolean {
  if (setup.enabled === false || setup.selectedModelId === '') {
    return true
  }
  const status = setup.models.find((m) => m.id === setup.selectedModelId)?.status
  return status !== undefined && status !== 'ready'
}

// Keep copy short and host-neutral: the paired computer may be a headless server.
export function cloudModelNeedsKey(t: Translate): string {
  return t('dictation.setup.cloudModelNeedsKey', 'Needs an OpenAI key')
}

export type DictationModelRowAction =
  | 'in-use'
  | 'use'
  | 'download'
  | 'downloading'
  | 'needs-api-key'

// Windows and managed SSH hosts may offer only cloud models; those rows must remain selectable.
export function dictationModelRowAction(
  model: MobileSpeechModel,
  selectedModelId: string | undefined
): DictationModelRowAction {
  if (model.status === 'ready') {
    return model.id === selectedModelId ? 'in-use' : 'use'
  }
  if (model.provider === 'openai') {
    return 'needs-api-key'
  }
  return isModelInFlight(model) ? 'downloading' : 'download'
}
