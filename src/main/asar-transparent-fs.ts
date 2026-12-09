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

import type { Stats } from 'node:fs'
import * as nodeFsPromises from 'node:fs/promises'
import { createRequire } from 'node:module'

type FsPromises = typeof nodeFsPromises

let resolvedPromises: FsPromises | undefined

function nativePromises(): FsPromises {
  if (resolvedPromises) {
    return resolvedPromises
  }
  try {
    // Why require and not an import: `original-fs` only exists inside Electron, so vitest, the
    // `quirky` CLI and the plain-node entrypoints must resolve `node:fs/promises` instead — and there
    // the shim does not exist either, so plain `fs` is already asar-transparent.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: original-fs mirrors the fs module's promises surface.
    const originalFs = createRequire(__filename)('original-fs') as { promises?: FsPromises }
    resolvedPromises =
      typeof originalFs.promises?.rm === 'function' ? originalFs.promises : nodeFsPromises
  } catch {
    resolvedPromises = nodeFsPromises
  }
  return resolvedPromises
}

// Why no gate: callers pass OS-listed paths (explorer and files.* mutations), which name an archive
// itself, never an entry inside one.
/** `fs.promises.rm` that sees a `*.asar` as the file it is rather than as a directory. */
export const rm: FsPromises['rm'] = (path, options) => nativePromises().rm(path, options)

/** `fs.promises.copyFile` that copies a `*.asar` as the file it is. */
export const copyFile: FsPromises['copyFile'] = (src, dest, mode) =>
  nativePromises().copyFile(src, dest, mode)

/** `fs.promises.lstat` that reports a `*.asar` as a file. */
export const lstat = (path: string): Promise<Stats> => nativePromises().lstat(path)

/** `fs.promises.realpath` that resolves a `*.asar` as a file. */
export const realpath = (path: string): Promise<string> => nativePromises().realpath(path)
