import { RELAY_REMOTE_DIR } from '../../ssh/remote-exec/remote-frame-protocol'
import { joinRemotePath } from '../../ssh/ssh-remote-platform'

/** `~/.quirky-remote` from the remote home. */
export function quirkydRemoteBaseDir(remoteHome: string): string {
  return joinRemotePath(remoteHome, RELAY_REMOTE_DIR)
}
