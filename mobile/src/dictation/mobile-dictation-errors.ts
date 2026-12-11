import {
  DICTATION_SESSION_LOST_MESSAGE,
  hostDictationErrorMessage
} from '../../../src/shared/speech/dictation/host-dictation-error-messages'
import { translate, type Translate } from '../i18n/mobile-i18n'

// Map setup errors to the setup sheet instead of leaving the mic entry point at a toast.
const SETUP_REQUIRED_CODES = new Set(['voice_dictation_disabled', 'voice_model_not_selected'])

// Headless servers lacked speech from 1.4.229 until #31174; name the required fix.
export function speechlessServerMessage(t: Translate): string {
  return t(
    'dictation.setup.serverUpdateRequired',
    'Update Quirky on this server to use voice dictation.'
  )
}

export function isSpeechlessServerError(message: string): boolean {
  return message.startsWith('speech_unavailable')
}

/**
 * Why dictation failed, in words. `hostUpdate` is the shared update line for the computer or server
 * this screen is on ("Needs a newer Quirky on …"); refusals an update fixes say it, or their old
 * sentence where the caller can't name it.
 */
export function dictationFailureMessage(
  message: string,
  t: Translate,
  hostUpdate?: string
): string {
  if (isSpeechlessServerError(message)) {
    return hostUpdate ?? speechlessServerMessage(t)
  }
  if (message === 'dictation_already_active' && hostUpdate) {
    // Only an older computer refuses a second device; another device is dictating there now.
    return t(
      'dictation.setup.inUseNeedsUpdate',
      'Dictation is already in use on another device. {{update}} to dictate from both.',
      { update: hostUpdate }
    )
  }
  const fallback = hostDictationErrorMessage(message)
  if (fallback === undefined) {
    return message
  }
  switch (message) {
    case 'dictation_already_active':
      return t('dictation.setup.alreadyActive', fallback)
    case 'dictation_session_limit':
      return t('dictation.setup.sessionLimit', fallback)
    case 'dictation_model_busy':
      return t('dictation.setup.modelBusy', fallback)
    case 'dictation_requires_mobile_client':
      return t('dictation.setup.repairRequired', fallback)
    case 'dictation_owner_mismatch':
    case 'dictation_stream_not_started':
    case 'dictation_stream_closing':
      return dictationSessionLostMessage(t)
    default:
      return fallback
  }
}

export function dictationSessionLostMessage(t: Translate): string {
  return t('dictation.setup.sessionLost', DICTATION_SESSION_LOST_MESSAGE)
}

export function dictationSessionErrorMessage(
  kind:
    | 'permission-denied'
    | 'unavailable'
    | 'recording-failed'
    | 'no-speech'
    | 'interrupted'
    | 'input-closed'
): string {
  switch (kind) {
    case 'permission-denied':
      return translate(
        'hooks.useMobileDictation.microphonePermissionDenied',
        'Microphone permission denied'
      )
    case 'unavailable':
      return translate(
        'hooks.useMobileDictation.microphoneInitFailed',
        'Failed to initialize microphone'
      )
    case 'recording-failed':
      return translate(
        'hooks.dictationDesktopStart.recordingFailed',
        'Failed to start microphone recording'
      )
    case 'no-speech':
      return translate('hooks.useMobileDictation.noSpeech', 'No speech detected.')
    case 'interrupted':
      return translate(
        'hooks.useMobileDictation.microphoneInterrupted',
        'Voice dictation stopped because the microphone was interrupted. Try again.'
      )
    case 'input-closed':
      return translate(
        'hooks.useMobileDictation.inputClosed',
        'Voice dictation stopped because this session is no longer accepting input. Try again.'
      )
  }
}

export function isDictationSetupRequiredError(message: string): boolean {
  return SETUP_REQUIRED_CODES.has(message) || message.startsWith('voice_model_not_ready:')
}
