import { translate } from '@/i18n/i18n'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { hasRuntimeRpcErrorCode } from '../../../../shared/runtime-rpc-error-code'

type EmulatorOperation = 'attach' | 'list' | 'shutdown'

export function emulatorPaneErrorMessage(error: unknown, operation: EmulatorOperation): string {
  if (hasRuntimeRpcErrorCode(error, 'emulator_input_blocked')) {
    return translate(
      'emulatorErrors.deviceHub',
      "Xcode's Device Hub is running, so the simulator is ignoring Quirky's touch and keyboard input. Quit Device Hub, which shuts the simulator down, then attach again."
    )
  }
  if (hasRuntimeRpcErrorCode(error, 'emulator_simctl_unavailable')) {
    return translate(
      'emulatorErrors.simulatorTools',
      'Xcode Simulator tools are unavailable. Install full Xcode, open it once, then select it with `{{command}}`.',
      { command: 'sudo xcode-select --switch /Applications/Xcode.app/Contents/Developer' }
    )
  }
  if (hasRuntimeRpcErrorCode(error, 'emulator_device_not_found')) {
    return translate(
      'emulatorErrors.deviceUnavailable',
      'The selected emulator is unavailable. Refresh the device list and choose another device.'
    )
  }
  if (hasRuntimeRpcErrorCode(error, 'emulator_disabled')) {
    return translate('emulatorErrors.disabled', 'Mobile Emulator is disabled in Settings.')
  }

  const data = error instanceof RuntimeRpcCallError ? error.response.error.data : undefined
  if (data && typeof data === 'object' && 'reason' in data) {
    if (data.reason === 'android_sdk_missing') {
      return translate(
        'emulatorErrors.androidSdk',
        'Android SDK not found. Install Android Studio and set ANDROID_HOME.'
      )
    }
    if ('device' in data && typeof data.device === 'string') {
      if (data.reason === 'android_boot_timeout') {
        return translate(
          'emulatorErrors.androidBootTimeout',
          'Android emulator “{{device}}” did not finish starting in time.',
          { device: data.device }
        )
      }
      if (data.reason === 'android_boot_stopped') {
        const message = translate(
          'emulatorErrors.androidBootStopped',
          'Android emulator “{{device}}” stopped before it finished starting.',
          { device: data.device }
        )
        return 'detail' in data && typeof data.detail === 'string' && data.detail
          ? `${message}\n${data.detail}`
          : message
      }
    }
  }

  const fallback = emulatorOperationFailed(operation)
  return error instanceof Error && error.message ? `${fallback}\n${error.message}` : fallback
}

function emulatorOperationFailed(operation: EmulatorOperation): string {
  switch (operation) {
    case 'attach':
      return translate(
        'auto.lib.open.mobile.emulator.tab.bf4f2a8a72',
        'Could not start the emulator. Check iOS or Android emulator setup and try another device.'
      )
    case 'list':
      return translate('emulatorErrors.list', 'Could not list emulator devices.')
    case 'shutdown':
      return translate(
        'emulatorErrors.shutdown',
        'Could not shut down the emulator. Try again, or stop it from your emulator manager.'
      )
  }
}
