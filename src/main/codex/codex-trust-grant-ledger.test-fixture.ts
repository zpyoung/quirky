import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  getCodexTrustGrantLedgerPath,
  type CodexTrustGrantLedgerHome
} from './codex-trust-grant-ledger'

/** Records a home in the ledger, as an earlier grant left it on disk. */
export function seedCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  home: CodexTrustGrantLedgerHome,
  ledgerPath = getCodexTrustGrantLedgerPath()
): void {
  const file = existsSync(ledgerPath)
    ? JSON.parse(readFileSync(ledgerPath, 'utf-8'))
    : { version: 1, homes: {} }
  file.homes[runtimeHomePath] = home
  mkdirSync(dirname(ledgerPath), { recursive: true })
  writeFileSync(ledgerPath, `${JSON.stringify(file, null, 2)}\n`, 'utf-8')
}
