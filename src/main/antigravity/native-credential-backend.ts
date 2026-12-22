import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { writeCredentialFileAtomic } from '../integration-credential-file'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import {
  readAntigravityMacOSCredential,
  writeAntigravityMacOSCredential
} from './native-macos-credentials'
import type { AntigravityCredentialBackend } from './native-account-service'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'

export function isAntigravityFileStorageHost(env: NodeJS.ProcessEnv): boolean {
  return ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION'].some((name) => Boolean(env[name]))
}

export function antigravityCredentialFilePath(home: string): string {
  return join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
}

export function usesAntigravityHostCredentialAuthority(
  env: NodeJS.ProcessEnv,
  hostHome: string
): boolean {
  return (
    resolve(env.HOME ?? hostHome) === resolve(hostHome) &&
    isAntigravityFileStorageHost(env) === isAntigravityFileStorageHost(process.env) &&
    !env.GEMINI_API_KEY &&
    !env.GOOGLE_API_KEY &&
    !env.AGY_ACP_FORCE_FILE_STORAGE &&
    !env.ANTIGRAVITY_HARNESS_PATH &&
    !['true', '1'].includes(env.AGY_ADC_AUTH?.toLowerCase() ?? '')
  )
}

export function createAntigravityFileCredentialBackend(path: string): AntigravityCredentialBackend {
  async function read() {
    if (!existsSync(path)) {
      return null
    }
    try {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.size > 64 * 1024 || (stat.mode & 0o077) !== 0) {
        throw new Error('unsafe credential file')
      }
      return parseAntigravityNativeCredential(readFileSync(path, 'utf8'))
    } catch {
      throw new Error('The Antigravity execution-host credential file could not be read safely.')
    }
  }
  return {
    read,
    async write(contents, expected, beforeWrite) {
      parseAntigravityNativeCredential(contents)
      if ((await read())?.contents !== (expected ?? undefined)) {
        throw new Error(CONFLICT)
      }
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      beforeWrite?.()
      writeCredentialFileAtomic(path, Buffer.from(contents, 'utf8'))
      if ((await read())?.contents !== contents) {
        throw new Error(CONFLICT)
      }
    }
  }
}

export function createAntigravityHostCredentialBackend(home: string): AntigravityCredentialBackend {
  const root = join(home, '.gemini', 'antigravity-cli')
  const file = createAntigravityFileCredentialBackend(antigravityCredentialFilePath(home))
  if (isAntigravityFileStorageHost(process.env)) {
    return file
  }
  if (process.platform !== 'darwin') {
    throw new Error(
      'Native Antigravity account switching is not supported on this host yet. Linux Secret Service needs a verified adapter.'
    )
  }
  const marker = join(root, 'cache', 'antigravity-keyring-unavailable')
  async function read() {
    if (existsSync(marker)) {
      throw new Error(
        'Antigravity has a keyring fallback marker; Quirky cannot verify which credential store agy will use.'
      )
    }
    return (await readAntigravityMacOSCredential()) ?? (await file.read())
  }
  return {
    read,
    async write(contents, expected, beforeWrite) {
      if ((await read())?.contents !== (expected ?? undefined)) {
        throw new Error(CONFLICT)
      }
      const native = await readAntigravityMacOSCredential()
      if (existsSync(marker)) {
        throw new Error(CONFLICT)
      }
      if (native) {
        if (native.contents !== expected) {
          throw new Error(CONFLICT)
        }
        beforeWrite?.()
        await writeAntigravityMacOSCredential(contents)
      } else {
        await file.write(contents, expected, beforeWrite)
      }
      if ((await read())?.contents !== contents) {
        throw new Error(CONFLICT)
      }
    }
  }
}
