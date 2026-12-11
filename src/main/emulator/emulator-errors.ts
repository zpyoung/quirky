// Why: shared error codes for emulator (mirrors BrowserErrorCode in shared/runtime-types; used by bridge, runtime, dispatcher, CLI handlers, skill examples). Keep codes stable for agents.
export class EmulatorError extends Error {
  code: EmulatorErrorCode
  constructor(
    code: EmulatorErrorCode,
    message: string,
    readonly data?: EmulatorErrorData
  ) {
    super(message)
    this.code = code
    this.name = 'EmulatorError'
  }
}

type EmulatorErrorData =
  | { reason: 'android_sdk_missing' }
  | { reason: 'android_boot_timeout'; device: string }
  | { reason: 'android_boot_stopped'; device: string; detail: string }

export type EmulatorErrorCode =
  | 'emulator_attach_superseded'
  | 'emulator_no_active'
  | 'emulator_device_not_found'
  | 'emulator_helper_failed'
  | 'emulator_input_blocked'
  | 'emulator_simctl_unavailable'
  | 'emulator_not_macos'
  | 'emulator_disabled'
  | 'emulator_unsupported'
  | 'emulator_error'
