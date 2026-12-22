import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'

export type RemoteWindowsTerminalCapabilities = {
  hostPlatform: NodeJS.Platform | null
}

export async function detectRemoteWindowsTerminalCapabilities(args: {
  connectionId: string
}): Promise<RemoteWindowsTerminalCapabilities> {
  throw new SshHostNotServedError(args.connectionId)
}
