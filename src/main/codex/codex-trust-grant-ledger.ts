import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveQuirkyManagedCodexHomePath } from './codex-home-paths'

// This ledger records, per runtime home, the hook identity Quirky was granted
// trust for and the Codex-computed hash, so cleanup can prove which records are
// its own.

export type CodexTrustGrantLedgerEntry = {
  /** getCodexHookTrustSignature() of the granted hook identity. */
  signature: string
  /** Codex-computed hash verified as trusted via hooks/list. */
  trustedHash: string
}

export type CodexTrustGrantLedgerHome = {
  /** Keyed by normalizeHookTrustKeyForLookup(trust key). */
  entries: Record<string, CodexTrustGrantLedgerEntry>
}

type CodexTrustGrantLedgerFile = {
  version: 1
  homes: Record<string, CodexTrustGrantLedgerHome>
}

// Why resolved, not created: a read for ~/.codex must not make Quirky's own home.
export function getCodexTrustGrantLedgerPath(): string {
  return join(dirname(resolveQuirkyManagedCodexHomePath()), 'trust-grant-ledger.json')
}

/**
 * An unreadable, absent or corrupt ledger degrades to empty. The only write path
 * skips a home it cannot find, so a failed read never drops other homes' grants.
 */
function readLedgerFile(ledgerPath: string): CodexTrustGrantLedgerFile {
  const empty: CodexTrustGrantLedgerFile = { version: 1, homes: {} }
  try {
    const parsed: unknown = JSON.parse(readFileSync(ledgerPath, 'utf-8'))
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      (parsed as CodexTrustGrantLedgerFile).version !== 1
    ) {
      return empty
    }
    const homes = (parsed as CodexTrustGrantLedgerFile).homes
    if (!homes || typeof homes !== 'object' || Array.isArray(homes)) {
      return empty
    }
    return { version: 1, homes }
  } catch {
    return empty
  }
}

function persistLedgerFile(ledgerPath: string, file: CodexTrustGrantLedgerFile): void {
  mkdirSync(dirname(ledgerPath), { recursive: true, mode: 0o700 })
  writeFileSync(ledgerPath, `${JSON.stringify(file, null, 2)}\n`, {
    encoding: 'utf-8',
    mode: 0o600
  })
}

export function readCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  ledgerPath = getCodexTrustGrantLedgerPath()
): CodexTrustGrantLedgerHome | null {
  const home = readLedgerFile(ledgerPath).homes[runtimeHomePath]
  if (!home || typeof home !== 'object' || Array.isArray(home)) {
    return null
  }
  if (!home.entries || typeof home.entries !== 'object' || Array.isArray(home.entries)) {
    return null
  }
  return home
}

export function removeCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  ledgerPath = getCodexTrustGrantLedgerPath()
): void {
  const file = readLedgerFile(ledgerPath)
  if (!(runtimeHomePath in file.homes)) {
    return
  }
  delete file.homes[runtimeHomePath]
  persistLedgerFile(ledgerPath, file)
}
