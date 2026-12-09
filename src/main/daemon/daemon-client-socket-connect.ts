import { connect, type Socket } from 'node:net'
import { DaemonProtocolError } from './types'
import { ensureDaemonSocketDir } from './daemon-socket-endpoint-path'
import { startResponsiveDeadline } from './daemon-responsive-deadline'

export function connectDaemonSocket(socketPath: string, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    // Throws inside the executor, so an untrusted relocated dir rejects before the hello token is sent.
    ensureDaemonSocketDir(socketPath)
    const socket = connect(socketPath)
    const cleanup = (): void => {
      cancelDeadline()
      socket.removeListener('connect', onConnect)
      socket.removeListener('error', onError)
    }
    const onConnect = (): void => {
      cleanup()
      resolve(socket)
    }
    const onError = (err: Error): void => {
      cleanup()
      reject(err)
    }
    // A connect that completed while this process was frozen must not be timed out ahead of its event.
    const cancelDeadline = startResponsiveDeadline(timeoutMs, () => {
      cleanup()
      socket.destroy()
      reject(new DaemonProtocolError('Connection timed out'))
    })

    socket.on('connect', onConnect)
    socket.on('error', onError)
  })
}

export function watchControlSocketBootstrap(control: Socket) {
  const failure = Promise.withResolvers<never>()
  const onClose = (): void =>
    failure.reject(new DaemonProtocolError('Control socket closed during connection'))
  control.on('error', failure.reject)
  control.on('close', onClose)
  const race = <T>(step: Promise<T>): Promise<T> => Promise.race([failure.promise, step])
  return {
    race,
    connect(connecting: Promise<Socket>): Promise<Socket> {
      return race(connecting).catch((error: unknown) => {
        void connecting.then(
          (late) => late.destroy(),
          () => {}
        )
        throw error
      })
    },
    stop(): void {
      control.off('error', failure.reject)
      control.off('close', onClose)
    }
  }
}

// Why: capture both sockets by value — the fields they came from are nulled on teardown,
// so a cleanup reading them back would unhook nothing.
export function armDaemonSocketCloseHandlers(
  controlSocket: Socket,
  streamSocket: Socket,
  handleClose: () => void,
  drainStream: (done: () => void) => void
): () => void {
  // Why drain first: handling the close destroys the stream socket, and a daemon's last output
  // (often a session's exit) can still sit unread behind the ingest bound.
  const handleControlClose = (): void => drainStream(handleClose)
  controlSocket.on('close', handleControlClose)
  controlSocket.on('error', handleControlClose)
  streamSocket.on('close', handleClose)
  streamSocket.on('error', handleClose)
  return () => {
    controlSocket.off('close', handleControlClose)
    controlSocket.off('error', handleControlClose)
    streamSocket.off('close', handleClose)
    streamSocket.off('error', handleClose)
  }
}

export function waitForDaemonConnectionAttempt(
  attempt: Promise<void>,
  timeoutMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancelDeadline = startResponsiveDeadline(timeoutMs, () => {
      reject(new DaemonProtocolError('Connection attempt wait timed out'))
    })
    attempt.then(
      () => {
        cancelDeadline()
        resolve()
      },
      (error) => {
        cancelDeadline()
        reject(error)
      }
    )
  })
}
