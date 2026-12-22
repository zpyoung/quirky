/**
 * The host-agnostic hostile-host setup: app environment and a real SshConnection. The Docker
 * matrix runs its cells through it.
 */
import { removeTreeSync } from '../../../shared/tree-removal'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setAppEnvironment } from '../../../shared/app-environment'
import type { SshTarget } from '../../../shared/ssh-types'
import { SshConnection } from '../connection/ssh-connection'

export function installHostileHostAppEnvironment(): () => void {
  const userData = mkdtempSync(join(tmpdir(), 'quirky-hostile-hosts-userdata-'))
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
  return () => removeTreeSync(userData)
}

export async function connectHostileHost(sshTarget: SshTarget): Promise<SshConnection> {
  const conn = new SshConnection(sshTarget, { onStateChange: () => {} })
  await conn.connect()
  return conn
}
