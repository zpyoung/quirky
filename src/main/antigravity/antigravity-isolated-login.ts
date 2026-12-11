import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import { writeCredentialFileAtomic } from '../integration-credential-file'
import { antigravityLegacyStore, antigravityMissing } from './antigravity-conversation-store'
import { getAntigravityAccountService, getAntigravityAccountVaultPath } from './native-account-host'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { createEncryptedAntigravityAccountStore } from './native-account-store'

const TOKEN_FILE = 'antigravity-oauth-token'

export type AntigravityLoginSnapshot = { contents: string; accountId?: string; chatLogin?: true }

export function antigravityLoginFingerprint(login: string): string {
  const { identity, authMethod } = parseAntigravityNativeCredential(login)
  return createHash('sha256')
    .update(identity ? JSON.stringify([identity.subject, authMethod]) : login)
    .digest('hex')
}

/** agy requires a native-format token file; only a private child home ever gets one. */
export function writeAntigravityProcessLogin(appData: string, contents: string): void {
  writeCredentialFileAtomic(join(appData, TOKEN_FILE), Buffer.from(contents, 'utf8'))
}

export async function readAntigravityProcessLogin(appData: string): Promise<string | null> {
  const path = join(appData, TOKEN_FILE)
  const entry = await lstat(path).catch((error: unknown) => {
    if (!antigravityMissing(error)) {
      throw error
    }
    return null
  })
  if (!entry) {
    return null
  }
  if (!entry.isFile() || entry.size > 64 * 1024 || (entry.mode & 0o077) !== 0) {
    throw new Error('Antigravity login could not be read from its private storage.')
  }
  return readFile(path, 'utf8')
}

export async function readAntigravityTerminalLogin(home: string): Promise<string | null> {
  return (await createAntigravityHostCredentialBackend(home).read())?.contents ?? null
}

export type AntigravityChatAccountKey = string

/** Validates the current named vault selection without reading or restoring the native login. */
export async function readSelectedAntigravityChatAccountKey(
  dataDirectory: string
): Promise<AntigravityChatAccountKey | null> {
  if (!hasAppEnvironment() || !existsSync(getAntigravityAccountVaultPath())) {
    return null
  }
  const dedicated = await createEncryptedAntigravityAccountStore(
    join(dataDirectory, 'antigravity-chat-login')
  ).read()
  if (dedicated.selectedAccountId) {
    return null
  }
  const selected = await getAntigravityAccountService({ runtime: 'host' }).readSelectedChatLogin()
  return selected?.accountId ?? null
}

export async function resolveAntigravityIsolatedLogin(input: {
  dataDirectory: string
  native: boolean
  preferLegacy: boolean
  home: string
}): Promise<AntigravityLoginSnapshot | null> {
  const { dataDirectory, native, preferLegacy, home } = input
  const chatLogin = (
    await createEncryptedAntigravityAccountStore(
      join(dataDirectory, 'antigravity-chat-login')
    ).read()
  ).accounts[0]
  if (native && chatLogin) {
    return { contents: chatLogin.credentials, chatLogin: true }
  }
  const protectionAvailable = hasAppEnvironment()
  const service =
    protectionAvailable && existsSync(getAntigravityAccountVaultPath())
      ? getAntigravityAccountService({ runtime: 'host' })
      : null
  const selected = await service?.readSelectedChatLogin()
  if (selected) {
    // Native agy may have signed into an account that predates its encrypted snapshot. Adopt a
    // distinguishable native login, but never substitute it when it belongs to another saved account.
    if (native && !preferLegacy) {
      const current = await readAntigravityTerminalLogin(home).catch(() => null)
      if (current) {
        return (await service?.resolveNativeChatLogin(current)) ?? selected
      }
    }
    return selected
  }
  const legacy = await readAntigravityProcessLogin(antigravityLegacyStore(dataDirectory))
  if (legacy) {
    return { contents: legacy }
  }
  if (chatLogin) {
    return { contents: chatLogin.credentials, chatLogin: true }
  }
  if (native && protectionAvailable) {
    const contents = await readAntigravityTerminalLogin(home)
    if (contents) {
      return (service ?? getAntigravityAccountService({ runtime: 'host' })).resolveNativeChatLogin(
        contents
      )
    }
  }
  return null
}

export async function saveAntigravityChatLogin(
  dataDirectory: string,
  contents: string
): Promise<void> {
  const login = parseAntigravityNativeCredential(contents)
  const store = createEncryptedAntigravityAccountStore(
    join(dataDirectory, 'antigravity-chat-login')
  )
  const timestamp = Date.now()
  await store.write({
    accounts: [
      {
        id: 'chat-login',
        email: login.identity?.email ?? null,
        subject: login.identity?.subject ?? null,
        authMethod: login.authMethod,
        credentials: contents,
        createdAt: timestamp,
        updatedAt: timestamp
      }
    ],
    selectedAccountId: 'chat-login'
  })
}

export async function refreshAntigravityChatLogin(
  dataDirectory: string,
  expected: string,
  contents: string
): Promise<void> {
  const store = createEncryptedAntigravityAccountStore(
    join(dataDirectory, 'antigravity-chat-login')
  )
  const vault = await store.read()
  const account = vault.accounts[0]
  if (
    account?.credentials !== expected ||
    !account.subject ||
    antigravityLoginFingerprint(expected) !== antigravityLoginFingerprint(contents)
  ) {
    return
  }
  account.credentials = contents
  account.updatedAt = Date.now()
  await store.write(vault)
}

export function antigravityExecutionHome(fallback: string): string {
  return hasAppEnvironment() ? getAppEnvironment().getPath('home') : fallback
}
