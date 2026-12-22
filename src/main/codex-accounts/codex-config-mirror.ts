import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  ensureCodexDaemonSocketGuard,
  syncSystemConfigIntoManagedCodexHome
} from '../codex/codex-config-mirror'
import { readCodexTopLevelModelProvider } from '../codex/codex-model-provider-config'
import type { Store } from '../persistence'

export type CanonicalCodexConfig = {
  contents: string
  sourceHomePath: string
}

export class CodexConfigMirror {
  constructor(
    private readonly store: Pick<Store, 'getSettings'>,
    private readonly assertManagedHomePath: (
      candidatePath: string,
      expectedAccountId?: string
    ) => string
  ) {}

  safeSyncToManagedHomes(): void {
    try {
      this.syncToManagedHomes()
    } catch (error) {
      console.warn('[codex-accounts] Failed to sync canonical config:', error)
    }
  }

  safeSyncIntoManagedHome(
    managedHomePath: string,
    canonicalConfig?: CanonicalCodexConfig | null,
    expectedAccountId?: string
  ): void {
    try {
      this.syncIntoManagedHome(managedHomePath, canonicalConfig, expectedAccountId)
    } catch (error) {
      console.warn('[codex-accounts] Failed to seed managed config:', error)
    }
  }

  assertOAuthAccountAddAllowed(canonicalConfig: CanonicalCodexConfig | null): void {
    const modelProvider = canonicalConfig
      ? readCodexTopLevelModelProvider(canonicalConfig.contents)
      : null
    if (!modelProvider || modelProvider === 'openai') {
      return
    }

    // Why: mirroring a custom-provider pin into an OAuth managed home makes
    // the new OAuth credentials inert; fail before login and leave user config intact.
    throw new Error(
      `Quirky cannot add a Codex OAuth account while ~/.codex/config.toml pins the custom provider ${JSON.stringify(modelProvider)}. Keep using the system-default account for this provider, or remove model_provider (or set it to "openai") before adding an OAuth account. Quirky left your config unchanged.`
    )
  }

  private syncToManagedHomes(): void {
    for (const account of this.store.getSettings().codexManagedAccounts) {
      try {
        this.syncIntoManagedHome(account.managedHomePath, undefined, account.id)
      } catch (error) {
        console.warn('[codex-accounts] Failed to sync managed config:', error)
      }
    }
  }

  private syncIntoManagedHome(
    managedHomePath: string,
    canonicalConfig = this.readHostConfig(),
    expectedAccountId?: string
  ): void {
    if (canonicalConfig === null) {
      ensureCodexDaemonSocketGuard(this.assertManagedHomePath(managedHomePath, expectedAccountId))
      return
    }
    const trustedManagedHomePath = this.assertManagedHomePath(managedHomePath, expectedAccountId)
    // Why: every account home is Codex's own CODEX_HOME. Preserve trust Codex
    // granted there while refreshing ordinary settings from the canonical source.
    syncSystemConfigIntoManagedCodexHome({
      runtimeHomePath: trustedManagedHomePath,
      systemHomePath: canonicalConfig.sourceHomePath
    })
  }

  readHostConfig(): CanonicalCodexConfig | null {
    const sourceHomePath = join(homedir(), '.codex')
    const primaryConfigPath = join(sourceHomePath, 'config.toml')
    if (!existsSync(primaryConfigPath)) {
      return null
    }
    try {
      return { contents: readFileSync(primaryConfigPath, 'utf-8'), sourceHomePath }
    } catch (error) {
      console.warn('[codex-accounts] Failed to read canonical config:', error)
      return null
    }
  }
}
