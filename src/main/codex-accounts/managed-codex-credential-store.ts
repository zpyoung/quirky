import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { observeAgentStateFile } from '../codex/codex-path-observation'
import { ManagedCodexHomeTemporarilyUnavailableError } from './host-codex-managed-home-ownership'

class UnsupportedCodexCredentialStoreError extends Error {}

export function usesCodexFileCredentialStore(config: Record<string, unknown>): boolean {
  return (
    config.cli_auth_credentials_store === undefined || config.cli_auth_credentials_store === 'file'
  )
}

export function assertCodexFileCredentialStoreConfig(contents: string): void {
  let settings: Record<string, unknown>
  try {
    settings = parseToml(contents)
  } catch {
    throw new ManagedCodexHomeTemporarilyUnavailableError(
      'Quirky could not verify the Codex credential store from config.toml.'
    )
  }
  if (!usesCodexFileCredentialStore(settings)) {
    throw new UnsupportedCodexCredentialStoreError(
      'Quirky managed Codex accounts require file-backed sign-in. This Codex home uses a different credential store; its sign-in was left unchanged.'
    )
  }
}

export function assertCodexFileCredentialStore(homePath: string): void {
  const config = observeAgentStateFile(join(homePath, 'config.toml'))
  if (config.kind === 'indeterminate') {
    throw new ManagedCodexHomeTemporarilyUnavailableError(
      'Quirky could not read config.toml to verify the Codex credential store.',
      { cause: config.error }
    )
  }
  if (config.kind === 'present') {
    assertCodexFileCredentialStoreConfig(config.value)
  }
}

export function canUseCodexFileCredentialStore(homePath: string): boolean {
  try {
    assertCodexFileCredentialStore(homePath)
    return true
  } catch (error) {
    if (
      error instanceof UnsupportedCodexCredentialStoreError ||
      error instanceof ManagedCodexHomeTemporarilyUnavailableError
    ) {
      return false
    }
    throw error
  }
}
