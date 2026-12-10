import { runProcess } from '@quirky/process-host'
import {
  decodeAntigravityKeychainValue,
  encodeAntigravityKeychainValue,
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'

function requireMacOS(): void {
  if (process.platform !== 'darwin') {
    throw new Error('The Antigravity macOS credential store is unavailable on this host.')
  }
}

async function runSecurity(args: string[], input?: string) {
  try {
    return await runProcess({
      program: '/usr/bin/security',
      args,
      input,
      timeoutMs: 3000,
      maxOutputBytes: 64 * 1024
    })
  } catch {
    // Child-process errors may embed credential-bearing output.
    throw new Error('The Antigravity macOS credential store could not be accessed.')
  }
}

export type AntigravityMacOSCredentialTarget = {
  service: string
  account: string
  keychainPath?: string
}
const nativeTarget: AntigravityMacOSCredentialTarget = { service: 'gemini', account: 'antigravity' }

// SecKeychainGetStatus reports the unlock bit without requesting the secret.
const READ_UNLOCK_STATE = `
ObjC.import('Security')
function run(argv) {
  var keychain = Ref()
  var status = Ref()
  if ($.SecKeychainOpen(argv[0], keychain) !== 0) return 'unknown'
  if ($.SecKeychainGetStatus(keychain[0], status) !== 0) return 'unknown'
  return (status[0] & 1) ? 'unlocked' : 'locked'
}`

export async function readAntigravityMacOSCredentialPresence(
  target = nativeTarget
): Promise<'present' | 'absent' | 'unverified'> {
  try {
    requireMacOS()
    const attributes = await runSecurity([
      'find-generic-password',
      '-s',
      target.service,
      '-a',
      target.account,
      ...(target.keychainPath ? [target.keychainPath] : [])
    ])
    if (attributes.timedOut || attributes.signal || attributes.outputTruncated) {
      return 'unverified'
    }
    if (attributes.code === 44) {
      return 'absent'
    }
    const path = /^keychain:\s+"(.+)"$/m.exec(attributes.stdout)?.[1]
    if (attributes.code !== 0 || !path) {
      return 'unverified'
    }
    const status = await runProcess({
      program: '/usr/bin/osascript',
      args: ['-l', 'JavaScript', '-e', READ_UNLOCK_STATE, '--', path],
      timeoutMs: 3000,
      maxOutputBytes: 1024
    })
    return !status.timedOut &&
      !status.signal &&
      !status.outputTruncated &&
      status.code === 0 &&
      status.stdout.trim() === 'unlocked'
      ? 'present'
      : 'unverified'
  } catch {
    return 'unverified'
  }
}

export async function readAntigravityMacOSCredential(
  target = nativeTarget
): Promise<AntigravityNativeCredential | null> {
  requireMacOS()
  const result = await runSecurity([
    'find-generic-password',
    '-s',
    target.service,
    '-a',
    target.account,
    '-w',
    ...(target.keychainPath ? [target.keychainPath] : [])
  ])
  if (!result.timedOut && !result.signal && !result.outputTruncated) {
    if (result.code === 44) {
      return null
    }
    if (result.code === 0) {
      return parseAntigravityNativeCredential(decodeAntigravityKeychainValue(result.stdout))
    }
  }
  throw new Error('The Antigravity macOS credential store could not be read.')
}

export async function writeAntigravityMacOSCredential(
  contents: string,
  target = nativeTarget
): Promise<void> {
  requireMacOS()
  parseAntigravityNativeCredential(contents)
  const encoded = encodeAntigravityKeychainValue(contents)
  const values = [target.service, target.account, target.keychainPath ?? '']
  if (values.some((value) => /[\r\n"\\]/.test(value))) {
    throw new Error('The Antigravity macOS credential target is invalid.')
  }
  const keychain = target.keychainPath ? ` "${target.keychainPath}"` : ''
  const input = `add-generic-password -U -s "${target.service}" -a "${target.account}" -w ${encoded}${keychain}\n`
  // security's interactive command buffer is limited; never risk a truncated credential write.
  if (Buffer.byteLength(input) > 4096) {
    throw new Error('Antigravity credentials exceed the macOS credential command limit.')
  }
  const result = await runSecurity(['-i'], input)
  if (result.code !== 0 || result.timedOut || result.signal || result.outputTruncated) {
    throw new Error('The Antigravity macOS credential store could not be updated.')
  }
  const actual = await readAntigravityMacOSCredential(target)
  if (actual?.contents !== contents) {
    throw new Error('The Antigravity macOS credential update could not be verified.')
  }
}
