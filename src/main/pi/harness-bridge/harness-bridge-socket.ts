import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// macOS allows 104 bytes including the terminator.
const SOCKET_PATH_MAX_BYTES = 103

export type HarnessBridgeSocket = { path: string; close: () => Promise<void> }

/** Listens in a new folder only this user can enter. */
export async function listenForHarnessExtension(
  onConnection: (socket: Socket) => void
): Promise<HarnessBridgeSocket> {
  const roots = [tmpdir(), '/tmp'].filter((root, at, all) => all.indexOf(root) === at)
  let refusal: unknown
  for (const root of roots) {
    const folder = await mkdtemp(join(await realpath(root), 'quirky-hb-'))
    const path = join(folder, randomBytes(4).toString('hex'))
    try {
      if (Buffer.byteLength(path) > SOCKET_PATH_MAX_BYTES) {
        throw new Error('The temporary folder path is too long for a socket')
      }
      await chmod(folder, 0o700)
      const server = createServer(onConnection)
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, () => {
          server.off('error', reject)
          resolve()
        })
      })
      await chmod(path, 0o600)
      return {
        path,
        close: async () => {
          server.close()
          await rm(folder, { recursive: true, force: true })
        }
      }
    } catch (error) {
      refusal = error
      await rm(folder, { recursive: true, force: true })
    }
  }
  throw refusal
}
