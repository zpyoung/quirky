import WebSocket from 'ws'
import {
  encodeServeSimTouchFrame,
  type ServeSimTouchFrame
} from '../../shared/emulator-touch-frame'

export type EmulatorGesturePoint = ServeSimTouchFrame

export function sendEmulatorGestureSequence(
  wsUrl: string,
  points: EmulatorGesturePoint[]
): Promise<void> {
  return sendFrameSequence(wsUrl, points.map(encodeServeSimTouchFrame), 'gesture')
}

const WS_OPEN_TIMEOUT_MS = 5_000

/** Sends encoded helper frames 16 ms apart over one socket, then closes it. */
export function sendServeSimFrameSequence(
  wsUrl: string,
  frames: readonly Uint8Array[]
): Promise<void> {
  return sendFrameSequence(wsUrl, frames, 'input')
}

async function sendFrameSequence(
  wsUrl: string,
  frames: readonly Uint8Array[],
  stream: 'gesture' | 'input'
): Promise<void> {
  const ws = new WebSocket(wsUrl)
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  let index = 0
  let timer: NodeJS.Timeout | null = null
  // a helper that accepts the TCP connection but never completes the upgrade must not hold the queue
  const openTimer = setTimeout(() => {
    cleanup()
    reject(new Error('Emulator input stream did not open in time'))
    ws.terminate()
  }, WS_OPEN_TIMEOUT_MS)
  const cleanup = (): void => {
    clearTimeout(openTimer)
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const sendNext = (): void => {
    if (index >= frames.length) {
      cleanup()
      timer = setTimeout(() => {
        resolve()
        ws.close()
      }, 50)
      return
    }
    ws.send(Buffer.from(frames[index++]))
    timer = setTimeout(sendNext, 16)
  }
  ws.on('open', () => {
    clearTimeout(openTimer)
    sendNext()
  })
  ws.on('error', (error) => {
    cleanup()
    reject(error)
  })
  ws.on('close', () => {
    cleanup()
    reject(new Error(`Emulator ${stream} stream closed before sequence completion`))
  })
  return promise
}
