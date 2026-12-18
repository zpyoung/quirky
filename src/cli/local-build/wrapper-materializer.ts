import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  LocalCliBuildManifestSchema,
  type LocalCliBuildManifest
} from '../../shared/local-modules/cli-build'
import { quotePosixShell } from '../../shared/shell-argument-quoting'
import { computeLocalCliBuildId } from './build-id'

export const LOCAL_CLI_WRAPPER_PREFIX = 'quirky-local-'
const WRAPPER_MARKER = '# quirky-local-build wrapper'

export type MaterializeLocalCliWrapperInput = {
  outDir: string
  manifest: LocalCliBuildManifest
  /** CLI bundle produced from the snapshot by the isolated build; must live under outDir. */
  bundlePath: string
  nodePath: string
  /** The installed recovery CLI; never written to or replaced. */
  installedCliPath: string
  pathEnv?: string
}

export type MaterializedLocalCliWrapper = { wrapperPath: string; manifestPath: string }

function canonical(path: string): string {
  const absolute = resolve(path)
  try {
    return realpathSync(absolute)
  } catch {
    const parent = dirname(absolute)
    return parent === absolute ? absolute : join(canonical(parent), absolute.slice(parent.length))
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Writes `<outDir>/bin/quirky-local-<buildId12>` plus its manifest. Throws instead of touching the
 * installed CLI, a PATH directory, or any file this module did not write.
 */
export function materializeLocalCliWrapper(
  input: MaterializeLocalCliWrapperInput
): MaterializedLocalCliWrapper {
  const manifest = LocalCliBuildManifestSchema.parse(input.manifest)
  if (manifest.buildId !== computeLocalCliBuildId(manifest.overlays, manifest.installedVersion)) {
    throw new Error('The local CLI build manifest buildId does not match its overlays.')
  }
  if (!isAbsolute(input.outDir) || !isAbsolute(input.bundlePath) || !isAbsolute(input.nodePath)) {
    throw new Error('Local CLI build paths must be absolute.')
  }
  const outDir = canonical(input.outDir)
  const binDir = join(outDir, 'bin')
  const wrapperPath = join(binDir, `${LOCAL_CLI_WRAPPER_PREFIX}${manifest.buildId.slice(0, 12)}`)
  const bundlePath = canonical(input.bundlePath)
  if (!isInside(outDir, bundlePath)) {
    throw new Error('The local CLI bundle must be inside the build output directory.')
  }
  const installedCli = canonical(input.installedCliPath)
  if (canonical(wrapperPath) === installedCli || isInside(dirname(installedCli), binDir)) {
    throw new Error('Refusing to write next to or over the installed Quirky CLI.')
  }
  const pathDirs = (input.pathEnv ?? process.env.PATH ?? '')
    .split(delimiter)
    .filter((entry) => isAbsolute(entry))
    .map(canonical)
  if (pathDirs.includes(binDir)) {
    throw new Error('Refusing to write the local CLI into a directory on PATH.')
  }

  const existing = lstatSync(wrapperPath, { throwIfNoEntry: false })
  if (
    existing &&
    (!existing.isFile() || !readFileSync(wrapperPath, 'utf8').includes(WRAPPER_MARKER))
  ) {
    throw new Error('Refusing to overwrite a file that is not a local CLI wrapper.')
  }

  mkdirSync(binDir, { recursive: true, mode: 0o755 })
  const manifestPath = join(outDir, `manifest-${manifest.buildId.slice(0, 12)}.json`)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  const script = [
    '#!/bin/sh',
    WRAPPER_MARKER,
    `exec ${quotePosixShell(input.nodePath)} ${quotePosixShell(bundlePath)} --local-build-manifest ${quotePosixShell(manifestPath)} "$@"`,
    ''
  ].join('\n')
  // rename keeps any running copy on its already-open inode
  const staged = `${wrapperPath}.tmp-${process.pid}`
  writeFileSync(staged, script, { mode: 0o755 })
  renameSync(staged, wrapperPath)
  return { wrapperPath, manifestPath }
}
