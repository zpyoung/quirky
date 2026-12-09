import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import {
  QUIRKYD_CLI_ENTRY_FILENAME,
  QUIRKYD_WINDOWS_CLI_LAUNCHER_FILENAME
} from '../../shared/quirkyd-artifacts'
import { nodeFileContentsEqual } from '../../shared/node-file-content-equality'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import { buildUnixCliLauncher } from '../cli/cli-dev-launcher'
import { writeFileAtomically } from '../codex-accounts/fs-utils'
import { resolveQuirkydInstallRoot, resolveUserDataPath } from './quirkyd-app-paths'

// Read by native/windows-cli-launcher: its presence beside quirky.exe selects the server mode.
export const QUIRKYD_WINDOWS_CLI_LAUNCHER_CONFIG_FILENAME = 'quirky-launcher.cfg'
const RETIRED_LAUNCHER_SUFFIX = '.retired'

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
  if (process.platform === 'win32') {
    launcherPath = await prepareWindowsLauncher(installRoot, entry, userDataPath, binDir)
    return
  }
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

export function buildWindowsCliLauncherConfig(
  nodePath: string,
  cliEntryPath: string,
  userDataPath: string
): string {
  return `node=${nodePath}\ncli=${cliEntryPath}\nuser-data=${userDataPath}\n`
}

/** A native exe, never a .cmd: cmd.exe reparses `%*` and cannot carry a multi-line body. */
async function prepareWindowsLauncher(
  installRoot: string,
  entry: string,
  userDataPath: string,
  binDir: string
): Promise<string | null> {
  const source = join(installRoot, ...QUIRKYD_WINDOWS_CLI_LAUNCHER_FILENAME.split('/'))
  if (!existsSync(source)) {
    return null
  }
  const path = join(binDir, 'quirky.exe')
  await mkdir(binDir, { recursive: true })
  await removeRetiredLaunchers(binDir)
  const binary = await readFile(source)
  if (!(await nodeFileContentsEqual(path, binary).catch(() => false))) {
    try {
      writeFileAtomically(path, binary)
    } catch {
      // A running `quirky` keeps its image mapped; Windows still lets it be renamed away.
      await rename(path, `${path}.${randomUUID()}${RETIRED_LAUNCHER_SUFFIX}`)
      writeFileAtomically(path, binary)
    }
  }
  const configPath = join(binDir, QUIRKYD_WINDOWS_CLI_LAUNCHER_CONFIG_FILENAME)
  const config = buildWindowsCliLauncherConfig(process.execPath, entry, userDataPath)
  if ((await readFile(configPath, 'utf8').catch(() => null)) !== config) {
    writeFileAtomically(configPath, config)
  }
  return path
}

async function removeRetiredLaunchers(binDir: string): Promise<void> {
  const names = await readdir(binDir).catch(() => [])
  await Promise.all(
    names
      .filter((name) => name.startsWith('quirky.exe.') && name.endsWith(RETIRED_LAUNCHER_SUFFIX))
      // One still running stays until a later start.
      .map((name) => rm(join(binDir, name), { force: true }).catch(() => {}))
  )
}
