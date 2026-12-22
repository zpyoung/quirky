import type { RemoteInstallTransport } from './remote-install-transport'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { remoteInstallGcTombstoneRegex, type RemoteInstallModel } from './remote-install-model'
import { removeRemoteTreeCommand } from '../../ssh/ssh-remote-commands'
import { joinRemotePath } from '../../ssh/ssh-remote-platform'

export async function cleanupRemoteInstallGcTombstones(
  conn: RemoteInstallTransport,
  model: RemoteInstallModel,
  baseDir: string,
  entries: string[]
): Promise<void> {
  // Why: a confirmed rename isolates these paths from any recreated install.
  // Strictly named leftovers are safe to retry after an interrupted GC pass.
  const tombstoneRegex = remoteInstallGcTombstoneRegex(model)
  for (const name of entries.filter((entry) => tombstoneRegex.test(entry))) {
    const tombstone = joinRemotePath(baseDir, name)
    await execCommand(conn, removeRemoteTreeCommand(tombstone), {
      wrapCommand: true
    }).catch((err) => {
      if (isUnconfirmedSshCommandTermination(err)) {
        throw err
      }
      console.warn(
        `[${model.id}] GC failed to remove tombstone ${tombstone}: ${err instanceof Error ? err.message : String(err)}`
      )
    })
  }
}
