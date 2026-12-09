// Why: Electron patches `fs` so a `*.asar` file reports `isDirectory() === true`, so Node's
// recursive `rm` descends into the archive, tries to `rmdir` a real file, and fails the parent with
// ENOTEMPTY. Every worktree that has ever run `pnpm install` carries at least one
// (`node_modules/.pnpm/electron@…/…/Electron.app/Contents/Resources/default_app.asar`), so a
// worktree removal aborts there deterministically — the residue is not a concurrent-writer race and
// no amount of retrying clears it. `original-fs` is Electron's unpatched `fs`; unlike
// `process.noAsar` it is scoped to this call rather than to the whole process, which matters because
// a multi-GB removal runs for seconds while the main process may still be loading modules out of
// `app.asar`. See `cli/appimage-payload-removal.ts` for the same bug at a call site short enough to
// use the process-global flag.

import type * as nodeFs from 'node:fs'
import * as nodeFsPromises from 'node:fs/promises'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'

type NativeFs = {
  promises: typeof nodeFsPromises
  lstat: (path: string) => Promise<nodeFs.Stats>
  realpath: (path: string) => Promise<string>
}

let resolved: NativeFs | undefined

function loadOriginalFs(): typeof nodeFs | null {
  try {
    // Why require and not an import: `original-fs` only exists inside Electron, so vitest, the
    // `quirky` CLI and the plain-node entrypoints fall back to `node:fs/promises` — and there
    // the shim does not exist either, so plain `fs` is already asar-transparent.
    return createRequire(__filename)('original-fs')
  } catch {
    return null
  }
}

function nativeFs(): NativeFs {
  if (!resolved) {
    const fs = loadOriginalFs()
    resolved = fs
      ? {
          promises: fs.promises,
          // Why callbacks: Electron's own fs.promises lstat/realpath promisify these callbacks.
          lstat: promisify(fs.lstat),
          realpath: promisify(fs.realpath.native)
        }
      : {
          promises: nodeFsPromises,
          lstat: (path) => nodeFsPromises.lstat(path),
          realpath: (path) => nodeFsPromises.realpath(path)
        }
  }
  return resolved
}

// Why no platform gate: OS-provided paths like import/upload sources are never inside an archive.
/** `fs.promises.rm` that sees a `*.asar` as the file it is rather than as a directory. */
export const rm: typeof nodeFs.promises.rm = (path, options) =>
  nativeFs().promises.rm(path, options)
export const unlink = (path: string): Promise<void> => nativeFs().promises.unlink(path)
/** `fs.promises.copyFile` that copies a `*.asar` as the file it is. */
export const copyFile = (src: string, dest: string, mode?: number): Promise<void> =>
  nativeFs().promises.copyFile(src, dest, mode)
export const lstat = (path: string): Promise<nodeFs.Stats> => nativeFs().lstat(path)
export const lstatBigInt = (path: string): Promise<nodeFs.BigIntStats> =>
  nativeFs().promises.lstat(path, { bigint: true })
export const realpath = (path: string): Promise<string> => nativeFs().realpath(path)
export const open: typeof nodeFs.promises.open = (path, flags, mode) =>
  nativeFs().promises.open(path, flags, mode)
export const readdirWithFileTypes = (path: string): Promise<nodeFs.Dirent[]> =>
  nativeFs().promises.readdir(path, { withFileTypes: true })
