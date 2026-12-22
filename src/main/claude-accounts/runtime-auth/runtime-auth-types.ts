import type { ClaudeEnvPatch } from '../environment'

export type ClaudeRuntimeAuthPreparation = {
  configDir: string
  envPatch: ClaudeEnvPatch
  provenance: string
  /** Usage only: why the selected account cannot be read; usage polling must not throw for it. */
  usageError?: string
}
