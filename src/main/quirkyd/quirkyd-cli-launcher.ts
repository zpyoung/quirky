import { chmod, mkdir, readFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { QUIRKYD_CLI_ENTRY_FILENAME } from '../../shared/quirkyd-artifacts'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import { buildUnixCliLauncher } from '../cli/cli-dev-launcher'
import { writeFileAtomically } from '../codex-accounts/fs-utils'
import { resolveQuirkydInstallRoot, resolveUserDataPath } from './quirkyd-app-paths'

let launcherPath: string | null = null

export function getQuirkydCliLauncherPath(): string | null {
  return launcherPath
}

export async function prepareQuirkydCliLauncher(): Promise<void> {
  launcherPath = null
  const installRoot = resolveQuirkydInstallRoot()
  const entry = join(installRoot, ...QUIRKYD_CLI_ENTRY_FILENAME.split('/'))
  // Older server slots and source-only runs may not include the CLI yet.
  if (!existsSync(entry)) {
    return
  }
  const userDataPath = resolveUserDataPath()
  const binDir = join(userDataPath, 'cli', 'bin')
  const standalone = isBunCompiledExecutable()
  const script = buildUnixCliLauncher(
    standalone ? realpathSync(process.execPath) : process.execPath,
    entry,
    userDataPath,
    standalone ? 'bun-compiled' : 'node'
  )
  await mkdir(binDir, { recursive: true })
  // Older clients type the Linux desktop `quirky-ide claude-teams` into server terminals.
  const names = process.platform === 'linux' ? ['quirky', 'quirky-ide'] : ['quirky']
  for (const name of names) {
    const path = join(binDir, name)
    const current = await readFile(path, 'utf8').catch(() => null)
    if (current !== script) {
      writeFileAtomically(path, script, { mode: 0o700 })
    }
    await chmod(path, 0o700)
  }
  launcherPath = join(binDir, 'quirky')
}
