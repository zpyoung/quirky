import type { RemoteInstallTransport } from '../../managed-server/install/remote-install-transport'
import { execCommand } from './remote-exec-command'

export function execHostCommand(
  conn: RemoteInstallTransport,
  command: string,
  options?: { signal?: AbortSignal; timeoutMs?: number; onStderr?: (stderr: string) => void }
): Promise<string> {
  // Why the dialect, not the os: the wrapper is POSIX shell, so it follows the command dialect.
  return execCommand(conn, command, {
    wrapCommand: true,
    ...options
  })
}
