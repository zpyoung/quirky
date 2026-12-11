import { lstatSync, mkdirSync, readFileSync, statSync, type Stats } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { getSecretStore } from '../../shared/secret-store'
import { writeCredentialFileAtomic } from '../integration-credential-file'
import type { AntigravityAccountSummary } from '../../shared/antigravity-account-types'
import { parseAntigravityNativeCredential } from './native-credential-codec'

export type StoredAntigravityAccount = AntigravityAccountSummary & { credentials: string }
export type AntigravityAccountVault = {
  accounts: StoredAntigravityAccount[]
  selectedAccountId: string | null
  terminalAutoSwitch?: boolean
}
export type AntigravityAccountStore = {
  read(): AntigravityAccountVault
  write(vault: AntigravityAccountVault): void
}

const MAX_VAULT_BYTES = 4 * 1024 * 1024

const savedUsageSchema = z.object({
  updatedAt: z.number().int().nonnegative(),
  buckets: z.array(
    z.object({
      name: z.string(),
      group: z.string().optional(),
      windowName: z.string().optional(),
      usedPercent: z.number().min(0).max(100),
      windowMinutes: z.number().int().nonnegative(),
      resetsAt: z.number().int().positive().nullable(),
      resetDescription: z.string().nullable()
    })
  )
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAccount(value: unknown): value is StoredAntigravityAccount {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    (value.email === null || typeof value.email === 'string') &&
    (value.subject === null || typeof value.subject === 'string') &&
    typeof value.authMethod === 'string' &&
    typeof value.createdAt === 'number' &&
    typeof value.updatedAt === 'number' &&
    typeof value.credentials === 'string'
  )
}

function requireProtection(): void {
  const secrets = getSecretStore()
  if (!secrets.isEncryptionAvailable() || secrets.describeProtectionGap() !== null) {
    throw new Error(
      'Protected secret storage is unavailable; Antigravity accounts were not changed.'
    )
  }
}

export function createEncryptedAntigravityAccountStore(path: string): AntigravityAccountStore {
  return {
    read() {
      let stat: Stats
      try {
        stat = lstatSync(path)
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          return { accounts: [], selectedAccountId: null }
        }
        throw new Error(
          'Antigravity account snapshots could not be read; the existing vault was preserved.',
          { cause: error }
        )
      }
      requireProtection()
      try {
        if (
          !stat.isFile() ||
          stat.size > MAX_VAULT_BYTES ||
          (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
        ) {
          throw new Error('unsafe vault')
        }
        const value: unknown = JSON.parse(getSecretStore().decryptString(readFileSync(path)))
        if (
          !isRecord(value) ||
          !Array.isArray(value.accounts) ||
          !value.accounts.every(isAccount) ||
          (value.selectedAccountId !== null && typeof value.selectedAccountId !== 'string')
        ) {
          throw new Error('invalid vault')
        }
        const ids = new Set(value.accounts.map((account) => account.id))
        if (
          ids.size !== value.accounts.length ||
          (value.selectedAccountId !== null && !ids.has(value.selectedAccountId))
        ) {
          throw new Error('invalid selection')
        }
        const accounts = value.accounts.map((account): StoredAntigravityAccount => {
          const { id, email, subject, authMethod, createdAt, updatedAt, credentials } = account
          const credential = parseAntigravityNativeCredential(credentials)
          if (
            credential.authMethod !== authMethod ||
            (credential.identity?.subject ?? null) !== subject
          ) {
            throw new Error('inconsistent identity')
          }
          const usage =
            account.usage === undefined ? undefined : savedUsageSchema.safeParse(account.usage)
          return {
            id,
            email,
            subject,
            authMethod,
            createdAt,
            updatedAt,
            credentials,
            ...(typeof account.displayName === 'string'
              ? { displayName: account.displayName }
              : {}),
            ...(usage?.success ? { usage: usage.data } : {})
          }
        })
        return {
          accounts,
          selectedAccountId: value.selectedAccountId,
          ...(value.terminalAutoSwitch === true ? { terminalAutoSwitch: true } : {})
        }
      } catch {
        throw new Error(
          'Antigravity account snapshots could not be read; the existing vault was preserved.'
        )
      }
    },
    write(vault) {
      requireProtection()
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      try {
        const encrypted = getSecretStore().encryptString(JSON.stringify(vault))
        if (encrypted.length > MAX_VAULT_BYTES) {
          throw new Error('vault exceeds readable size')
        }
        writeCredentialFileAtomic(path, encrypted)
        if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
          throw new Error('unsafe permissions')
        }
      } catch {
        throw new Error('Antigravity account snapshots could not be saved.')
      }
    }
  }
}
