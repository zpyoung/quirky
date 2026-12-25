import { createServer } from 'node:net'

/**
 * The port a listener could be opened on, closed again before it is returned. Rejects with
 * `EADDRINUSE` as the error's `cause`, which is what tells a busy port from an unusable one.
 */
export function bindLoopbackPort(localPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', (err: NodeJS.ErrnoException) => {
      reject(
        new Error(`Local port 127.0.0.1:${localPort} is not available: ${err.message}`, {
          cause: err.code
        })
      )
    })
    server.once('listening', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : localPort
      server.close(() => resolve(port))
    })
    server.listen(localPort, '127.0.0.1')
  })
}
