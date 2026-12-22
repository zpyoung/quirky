import { pbkdf2Sync } from 'node:crypto'
import { runProcessSync } from '@quirky/process-host'
import { diag } from './browser-cookie-import-diagnostics'
import type { EncryptionKeyResult } from './browser-cookie-sqlite'

const PBKDF2_ITERATIONS = 1003
const PBKDF2_KEY_LENGTH = 16
const PBKDF2_SALT = 'saltysalt'

/** Derives the Chromium OSCrypt AES-128 key from a keychain password (saltysalt, 1003 rounds, SHA-1). */
export function deriveOsCryptKey(password: string): Buffer {
  return pbkdf2Sync(password, PBKDF2_SALT, PBKDF2_ITERATIONS, PBKDF2_KEY_LENGTH, 'sha1')
}

function runKeychainCommand(program: string, args: readonly string[], timeoutMs: number): string {
  const result = runProcessSync({ program, args, timeoutMs })
  if (result.code !== 0 || result.timedOut) {
    throw new Error(`${program} exited with code ${result.code ?? 'unknown'}`)
  }
  return result.stdout.trim()
}

export function getEncryptionKey(
  keychainService: string,
  keychainAccount: string
): EncryptionKeyResult | null {
  if (process.platform === 'darwin') {
    return getMacEncryptionKey(keychainService, keychainAccount)
  }
  if (process.platform === 'linux') {
    return getLinuxEncryptionKey(keychainService, keychainAccount)
  }
  return null
}

export function getMacEncryptionKey(
  keychainService: string,
  keychainAccount: string
): EncryptionKeyResult | null {
  try {
    const raw = runKeychainCommand(
      'security',
      ['find-generic-password', '-s', keychainService, '-a', keychainAccount, '-w'],
      30_000
    )
    return {
      keysByVersion: {
        v10: deriveOsCryptKey(raw)
      }
    }
  } catch {
    return null
  }
}

export function getLinuxEncryptionKey(
  keychainService: string,
  keychainAccount: string
): EncryptionKeyResult | null {
  // Chromium uses v11 only with OS key storage; without it, Linux writes v10 with hardcoded
  // "peanuts". Keep eligibility explicit because CBC cannot authenticate a wrong-key result.
  const v10Key = pbkdf2Sync('peanuts', PBKDF2_SALT, 1, PBKDF2_KEY_LENGTH, 'sha1')

  let keyringPassword = ''
  try {
    // Why: GNOME keyring stores the Chrome Safe Storage password via secret-tool.
    keyringPassword = runKeychainCommand(
      'secret-tool',
      ['lookup', 'service', keychainService, 'account', keychainAccount],
      5_000
    )
  } catch {
    // Why: fall back to application-based lookup used by newer Chromium versions.
    try {
      const app = keychainAccount.toLowerCase().replaceAll(' ', '')
      keyringPassword = runKeychainCommand('secret-tool', ['lookup', 'application', app], 5_000)
    } catch {
      diag('  Linux keyring unavailable — v11 cookies cannot be decrypted')
    }
  }

  if (!keyringPassword) {
    return {
      keysByVersion: { v10: v10Key },
      keyringUnavailable: true
    }
  }

  const v11Key = pbkdf2Sync(keyringPassword, PBKDF2_SALT, 1, PBKDF2_KEY_LENGTH, 'sha1')
  return { keysByVersion: { v10: v10Key, v11: v11Key } }
}
