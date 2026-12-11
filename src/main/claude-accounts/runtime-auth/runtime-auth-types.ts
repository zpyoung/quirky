import type { ClaudeEnvPatch } from '../environment'

export type ClaudeRuntimeAuthPreparation = {
  configDir: string
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
  wslLinuxConfigDir?: string | null
  envPatch: ClaudeEnvPatch
  provenance: string
  /** Owner-prepared terminal route; empty preserves the native default Keychain lookup. */
  terminalConfigDir?: string
  /** Usage only: why the selected account cannot be read; usage polling must not throw for it. */
  usageError?: string
}
