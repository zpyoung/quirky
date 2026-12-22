import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isDescendantOrEqual } from '../ipc/filesystem-path-containment'
import { readNodeFileHandleWithinLimit } from '../../shared/node-bounded-file-reader'
import {
  TERMINAL_KITTY_FILE_MAX_BYTES,
  type TerminalKittyFileRequest,
  type TerminalKittyFileResult
} from '../../shared/terminal-kitty-file'
import { kittyTemporaryRoots } from './terminal-kitty-temporary-roots'

export async function readTerminalKittyFile(
  request: TerminalKittyFileRequest,
  owner: { workspacePath: string | null },
  signal?: AbortSignal
): Promise<TerminalKittyFileResult> {
  signal?.throwIfAborted()
  const path = resolveKittyFilePath(request.path)
  const { workspacePath } = owner
  const [canonical, workspaceRoot, tempRoots] = await Promise.all([
    realpath(path),
    workspacePath ? realpath(workspacePath) : null,
    kittyTemporaryRoots()
  ])
  const roots = workspaceRoot ? [workspaceRoot, ...tempRoots] : tempRoots
  if (!roots.some((root) => isDescendantOrEqual(canonical, root))) {
    throw new Error('Kitty image file is outside this terminal workspace and temporary folders')
  }
  const expected = await lstat(canonical)
  if (!expected.isFile() || expected.nlink !== 1) {
    throw new Error('Kitty image must be a regular file without hard links')
  }
  signal?.throwIfAborted()
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW
  const handle = await open(canonical, flags)
  try {
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.dev !== expected.dev ||
      opened.ino !== expected.ino ||
      (await realpath(path)) !== canonical
    ) {
      throw new Error('Kitty image file changed before reading')
    }
    const { buffer } = await readNodeFileHandleWithinLimit(handle, TERMINAL_KITTY_FILE_MAX_BYTES, {
      regularFileOnly: true,
      signal,
      window: { offset: request.offset ?? 0, length: request.length }
    })
    signal?.throwIfAborted()
    return { base64: buffer.toString('base64') }
  } finally {
    await handle.close()
  }
}

export function resolveKittyFilePath(path: string): string {
  if (!path || path.length > 4096 || path.includes('\0')) {
    throw new Error('Invalid Kitty image file path')
  }
  if (!isAbsolute(path)) {
    throw new Error('Kitty image path must be an absolute local file path')
  }
  return path
}
