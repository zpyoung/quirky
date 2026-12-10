import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@quirky/process-host'
import agentsBundle from '../../shared/macos-agents-bundle.json'
import { cloneMacTree } from '../macos-tree-clone'
import { rm } from '../asar-transparent-fs'
import { ensurePrivateDir } from './daemon-private-file-modes'
import { inspectMacProcessCodeIdentity } from './daemon-mac-code-identity'

/** Packaged by config/scripts/macos-terminal-host-bundle.cjs; its main executable is plain Node. */
export const MAC_TERMINAL_HOST_BUNDLE = `${agentsBundle.name}.app`
export const MAC_TERMINAL_HOST_EXECUTABLE = agentsBundle.executable
const LEGACY_TERMINAL_HOST_BUNDLE = 'Quirky Terminal Host.app'
export const MAC_DAEMON_BUNDLE_NAMES = [
  MAC_TERMINAL_HOST_BUNDLE,
  LEGACY_TERMINAL_HOST_BUNDLE
] as const
/** One published copy per helper build: `terminal-host-<helper CDHash>`. */
export const MAC_DAEMON_COPY_PREFIX = 'terminal-host-'

export type MacDaemonBundle = {
  directory: string
  appId: string
  execPath: string
  entryPath: string
}

/** Private signed copies the updater never touches. */
export function getMacDaemonBundleRoot(userDataPath: string): string {
  return join(userDataPath, 'daemon-host', 'macos')
}

/** Spotlight skips `.noindex` folders, so a copy is never indexed or listed as an app. */
export function macDaemonCopyBundlePath(
  directory: string,
  bundleName = MAC_TERMINAL_HOST_BUNDLE
): string {
  return join(directory, 'app.noindex', bundleName)
}

function describeCopy(directory: string, bundleName: string, appId: string): MacDaemonBundle {
  const contents = join(macDaemonCopyBundlePath(directory, bundleName), 'Contents')
  return {
    directory,
    appId,
    execPath: join(contents, 'MacOS', MAC_TERMINAL_HOST_EXECUTABLE),
    entryPath: join(contents, 'Resources', 'daemon', 'out', 'main', 'daemon-entry.js')
  }
}

function appBundleForMainExecutable(executable: string): string {
  const bundle = resolve(dirname(executable), '..', '..')
  if (
    !isAbsolute(executable) ||
    !bundle.endsWith('.app') ||
    dirname(executable) !== join(bundle, 'Contents', 'MacOS')
  ) {
    throw new Error('The running macOS process is not an app bundle executable')
  }
  return bundle
}

async function displayCodesign(args: string[], signal: AbortSignal): Promise<string[]> {
  const result = await runProcess({
    program: '/usr/bin/codesign',
    args,
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024,
    signal
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error(`Could not read code signature for ${args.at(-1)}`)
  }
  // codesign writes display fields to stderr.
  return `${result.stderr}\n${result.stdout}`.split(/\r?\n/)
}

function codesignField(lines: string[], prefix: string): string {
  const line = lines.find((candidate) => candidate.startsWith(prefix))
  if (!line) {
    throw new Error(`Could not read ${prefix.trim()} from codesign`)
  }
  return line.slice(prefix.length)
}

function helperRequirement(appRequirement: string, appId: string): string {
  const identifier = /^identifier (?:"([A-Za-z0-9.-]+)"|([A-Za-z0-9.-]+))(?= and )/.exec(
    appRequirement
  )
  if (!identifier || (identifier[1] ?? identifier[2]) !== appId) {
    throw new Error('The macOS app has no identifier-based signing requirement')
  }
  // Retain the app's certificate requirements, not its identifier. Ad hoc builds still fall back.
  return `identifier "${appId}${agentsBundle.idSuffix}"${appRequirement.slice(identifier[0].length)}`
}

/** The copy of the running app's helper for its build, published once and reused after. */
export async function materializeMacDaemonBundle(
  root: string,
  signal: AbortSignal
): Promise<MacDaemonBundle> {
  // Not process.execPath: after an update that path names the new bundle, not the running one.
  const running = await inspectMacProcessCodeIdentity(process.pid)
  if (!running.executablePath) {
    throw new Error('Could not resolve the running macOS app bundle')
  }
  const appBundle = await realpath(appBundleForMainExecutable(running.executablePath))
  const helpers = join(appBundle, 'Contents', 'Helpers')
  const bundleName = MAC_DAEMON_BUNDLE_NAMES.find((name) => existsSync(join(helpers, name)))
  if (!bundleName) {
    throw new Error('The running macOS app has no terminal host bundle')
  }
  const source = join(helpers, bundleName)
  const cdhash = codesignField(await displayCodesign(['-dvvv', source], signal), 'CDHash=')
  if (!/^[0-9a-f]{40,64}$/.test(cdhash)) {
    throw new Error('The macOS terminal host has an unexpected CDHash')
  }
  const name = `${MAC_DAEMON_COPY_PREFIX}${cdhash}`
  const appSignature = await displayCodesign(['--display', '--verbose=1', '-r-', appBundle], signal)
  const appId = codesignField(appSignature, 'Identifier=')
  const copy = describeCopy(join(root, name), bundleName, appId)
  // Only a verified copy is ever renamed into place, so presence alone proves it.
  if (existsSync(copy.directory)) {
    return copy
  }
  const appRequirement = codesignField(appSignature, 'designated => ')
  const requirement =
    bundleName === LEGACY_TERMINAL_HOST_BUNDLE
      ? appRequirement
      : helperRequirement(appRequirement, appId)
  ensurePrivateDir(root)
  // The pid keeps this process's collection off its own in-flight staging copy.
  const staging = await mkdtemp(join(root, `${name}.staging-${process.pid}-`))
  try {
    const stagedBundle = macDaemonCopyBundlePath(staging, bundleName)
    await mkdir(dirname(stagedBundle))
    await cloneMacTree(source, stagedBundle, signal)
    const verified = await runProcess({
      program: '/usr/bin/codesign',
      args: ['--verify', '--strict', '-R', `=${requirement}`, stagedBundle],
      maxOutputBytes: 8192,
      signal
    })
    if (verified.code !== 0 || verified.timedOut) {
      throw new Error(
        "The macOS terminal host copy does not satisfy this install's signing requirement"
      )
    }
    await rename(staging, copy.directory).catch((error: unknown) => {
      // Losing to a concurrent publisher is fine: its copy passed the same verification.
      if (!existsSync(copy.directory)) {
        throw error
      }
    })
    return copy
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
