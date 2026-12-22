export type PtyOwnerBackend = 'posix-pty' | 'windows-conpty' | 'windows-wsl'

export function resolvePtyOwnerBackend(): PtyOwnerBackend {
  return 'posix-pty'
}
