import { StringDecoder } from 'node:string_decoder'
import { quotePosixShell } from '../../shared/shell-argument-quoting'
import type { SshConnectionManager } from './connection/ssh-connection-manager'
import type { FilesystemPathFlavor } from '../../shared/filesystem-entry-types'
import { sortDirEntries } from '../../shared/file-name-sort'
import { buildPosixStdoutFence } from '../../shared/posix-stdout-fence'

export type RemoteDirEntry = {
  name: string
  isDirectory: boolean
}

export type RemoteBrowseResult = {
  entries: RemoteDirEntry[]
  resolvedPath: string
  pathFlavor: FilesystemPathFlavor
}

const SSH_BROWSE_TIMEOUT_MS = 15_000

// Why: relay fs.readDir needs workspace-root ACLs that don't exist until a repo is added, so browse over raw SSH exec.
export async function browseSshDirectory(
  manager: SshConnectionManager | null,
  targetId: string,
  dirPath: string
): Promise<RemoteBrowseResult> {
  if (!manager) {
    throw new Error('SSH connection manager not initialized')
  }
  const conn = manager.getConnection(targetId)
  if (!conn) {
    throw new Error(`SSH connection "${targetId}" not found`)
  }

  return browseWithPosixShell(conn, dirPath)
}

const POSIX_LIST_WITH_DIR_MARKERS =
  'entries=$(command ls -1A) && printf \'%s\\n\' "$entries" | while IFS= read -r f; do ' +
  'if [ -d "$f" ]; then printf \'%s/\\n\' "$f"; else printf \'%s\\n\' "$f"; fi; done'

type SshBrowseConnection = NonNullable<ReturnType<SshConnectionManager['getConnection']>>

function browseWithPosixShell(
  conn: SshBrowseConnection,
  dirPath: string
): Promise<RemoteBrowseResult> {
  // Why: `command ls` skips aliases; capturing it keeps a failing ls exiting non-zero (not looking empty).
  // The trailing / comes from `[ -d ]`, which follows symlinks (ls -p doesn't); broken links and loops test false.
  return runBrowseCommand(
    conn,
    `cd ${shellEscape(dirPath)} && pwd && ${POSIX_LIST_WITH_DIR_MARKERS}`
  )
}

async function runBrowseCommand(
  conn: SshBrowseConnection,
  command: string
): Promise<RemoteBrowseResult> {
  // Why: login-shell rc output would otherwise be read as the resolved path.
  const fence = buildPosixStdoutFence(command, 'SSH')
  const channel = await conn.execWithClosedStdin(fence.command)

  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    // SSH packets can end mid-character; decoders carry partial bytes into the next packet
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    let exitCode: number | null = null
    let exitObserved = false
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

    const cleanup = (): void => {
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      channel.off('data', onStdoutData)
      channel.stderr.off('data', onStderrData)
      channel.off('exit', onExit)
      channel.off('close', onClose)
      channel.off('error', onError)
      channel.stderr.off('error', onError)
    }
    const rejectOnce = (error: Error): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(error)
    }
    const closeChannel = (): void => {
      const closable = channel as { close?: () => void; destroy?: () => void }
      try {
        if (typeof closable.close === 'function') {
          closable.close()
        } else if (typeof closable.destroy === 'function') {
          closable.destroy()
        }
      } catch {
        /* best effort */
      }
    }
    const onTimeout = (): void => {
      // Why: no relay deadline exists during add-project browsing, so bound this raw exec channel or Add Remote Project hangs forever.
      rejectOnce(new Error('Remote directory listing timed out'))
      closeChannel()
    }
    const resolveOnce = (result: RemoteBrowseResult): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(result)
    }

    const onStdoutData = (data: Buffer): void => {
      stdout += stdoutDecoder.write(data)
    }
    const onStderrData = (data: Buffer): void => {
      stderr += stderrDecoder.write(data)
    }
    // `exit` fires before `close`; capture the code to tell a failed `ls` (that still printed `pwd`) from an empty listing.
    const onExit = (code: number | null): void => {
      exitObserved = true
      exitCode = code
    }
    const onError = (error: Error): void => {
      rejectOnce(error)
    }
    const onClose = (code?: number | null): void => {
      // Why: ssh2 can emit `exit` before `exec` resolves; `close` repeats the status.
      if (!exitObserved && typeof code === 'number') {
        exitCode = code
      }
      stdout += stdoutDecoder.end()
      stderr += stderrDecoder.end()
      stdout = fence.readStdout(stdout) ?? stdout
      // Why: a null exitCode (channel closed without exit status) isn't success; don't treat empty stdout as an empty dir.
      if (exitCode !== 0) {
        const msg =
          stderr.trim() ||
          (exitCode === null
            ? 'Remote listing failed (channel closed without exit status)'
            : `Remote listing failed (exit ${exitCode})`)
        rejectOnce(new Error(msg))
        return
      }
      if (stderr.trim() && !stdout.trim()) {
        rejectOnce(new Error(stderr.trim()))
        return
      }

      const lines = stdout.trim().split(/\r?\n/)
      if (lines.length === 0) {
        rejectOnce(new Error('Empty response from remote'))
        return
      }

      const resolvedPath = lines[0]
      const entries: RemoteDirEntry[] = []

      for (let i = 1; i < lines.length; i++) {
        const line = lines[i]
        if (!line || line === './' || line === '../') {
          continue
        }
        if (line.endsWith('/')) {
          entries.push({ name: line.slice(0, -1), isDirectory: true })
        } else {
          entries.push({ name: line, isDirectory: false })
        }
      }

      // Sort: directories first, then natural name order (matches the Explorer)
      sortDirEntries(entries)

      resolveOnce({ entries, resolvedPath, pathFlavor: 'posix' })
    }

    channel.on('data', onStdoutData)
    channel.stderr.on('data', onStderrData)
    channel.on('exit', onExit)
    channel.on('close', onClose)
    // Why: SSH exec streams emit `error` on transport loss; without a scoped listener a disappearing remote can become process-fatal.
    channel.on('error', onError)
    channel.stderr.on('error', onError)
    timeout = setTimeout(onTimeout, SSH_BROWSE_TIMEOUT_MS)
    if (typeof timeout.unref === 'function') {
      timeout.unref()
    }
  })
}

// Why: single-quote to block shell injection; ~ needs $HOME since single quotes suppress tilde expansion.
function shellEscape(s: string): string {
  if (s === '~') {
    return '"$HOME"'
  }
  if (s.startsWith('~/')) {
    return `"$HOME"/${quotePosixShell(s.slice(2))}`
  }
  return quotePosixShell(s)
}
