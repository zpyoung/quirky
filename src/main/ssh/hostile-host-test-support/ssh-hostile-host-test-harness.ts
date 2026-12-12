/**
 * The host-agnostic hostile-host setup: app environment and a real SshConnection. The Docker
 * matrix and the Windows SSH-host lanes both run cells through it.
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setAppEnvironment } from '../../../shared/app-environment'
import { removeTreeSync } from '../../../shared/windows-transient-lock-removal'
import type { SshTarget } from '../../../shared/ssh-types'
import { readHostKeyType } from '../config/ssh-known-hosts'
import { SshConnection } from '../connection/ssh-connection'
import { initSshHostKeyStoreFile, trustHostKey } from '../ssh-host-key-store'

// Why: the loopback fixture generates its host key beside the client identity file.
const GENERATED_HOST_KEY_PUBLIC_FILE = 'ssh_host_ed25519_key.pub'

export function installHostileHostAppEnvironment(): () => void {
  const userData = mkdtempSync(join(tmpdir(), 'quirky-hostile-hosts-userdata-'))
  try {
    const { version } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    setAppEnvironment({
      getPath: (name) => (name === 'userData' ? userData : tmpdir()),
      getAppPath: () => process.cwd(),
      getVersion: () => version,
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    // Why: without the production store bound to this disposable profile, SshConnection warns
    // that the store is unavailable and falls back to the user's ambient known_hosts.
    initSshHostKeyStoreFile(join(userData, 'quirky.json'))
  } catch (error) {
    removeTreeSync(userData)
    throw error
  }
  return () => removeTreeSync(userData)
}

/**
 * Pin the loopback fixture's generated host key through the production store. Docker and
 * Windows targets have no local public key file, so their first contact is recorded by
 * SshConnection through the same disposable store instead.
 */
async function pinGeneratedHostKey(sshTarget: SshTarget) {
  if (!sshTarget.identityFile) {
    return
  }
  const publicKeyFile = join(dirname(sshTarget.identityFile), GENERATED_HOST_KEY_PUBLIC_FILE)
  let contents: string
  try {
    contents = await readFile(publicKeyFile, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
  const [keyType, encodedKey] = contents.trim().split(/\s+/)
  const key = encodedKey ? Buffer.from(encodedKey, 'base64') : Buffer.alloc(0)
  if (!keyType || !encodedKey || key.length === 0 || readHostKeyType(key) !== keyType) {
    throw new Error(`generated host key ${publicKeyFile} is not a usable public key`)
  }
  await trustHostKey({ host: sshTarget.host, port: sshTarget.port, keyType, key })
}

export async function connectHostileHost(sshTarget: SshTarget) {
  await pinGeneratedHostKey(sshTarget)
  const conn = new SshConnection(sshTarget, { onStateChange: () => {} })
  try {
    await conn.connect()
  } catch (error) {
    await conn.disconnect({ quiet: true })
    throw error
  }
  return conn
}
