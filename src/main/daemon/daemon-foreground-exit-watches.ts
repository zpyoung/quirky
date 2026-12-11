import type { Socket } from 'node:net'
import type {
  ArmForegroundExitWatch,
  PtyForegroundExitWatchRequest,
  PtyForegroundExitWatchResult
} from '../../shared/pty-foreground-exit-watch'
import { recognizeAgentProcess } from '../../shared/agent-process-recognition'

// A silent tcsetpgrp or exec can change ownership without either a PTY byte or a PID exit.
const WATCH_LEASE_MS = 25_000

type Watch = {
  id: string
  incarnationId: string
  signal: AbortSignal
  cancel: () => void
  isCurrent: () => boolean
  result: Promise<{ result: Promise<boolean> } | null>
}

export class DaemonForegroundExitWatches {
  private readonly bySocket = new WeakMap<Socket, Map<string, Watch>>()

  async route(
    socket: Socket,
    request: PtyForegroundExitWatchRequest,
    isCurrent: () => boolean,
    arm: ArmForegroundExitWatch
  ): Promise<PtyForegroundExitWatchResult> {
    const { id, incarnationId, watchId } = request
    let sessions = this.bySocket.get(socket)
    const previous = sessions?.get(id)
    if (request.action !== 'arm') {
      if (!previous || previous.id !== watchId || previous.incarnationId !== incarnationId) {
        return null
      }
      if (request.action === 'cancel') {
        previous.cancel()
        return null
      }
      try {
        const armed = await previous.result
        const observed = await armed?.result
        return observed === true && !previous.signal.aborted && previous.isCurrent() && isCurrent()
          ? 'exited'
          : 'retry'
      } finally {
        previous.cancel()
      }
    }
    const process = recognizeAgentProcess(request.processName)
    if (!process || !isCurrent()) {
      return null
    }
    if (previous) {
      return null
    }
    if (!sessions) {
      const current = new Map<string, Watch>()
      sessions = current
      this.bySocket.set(socket, current)
      socket.once('close', () => {
        for (const watch of current.values()) {
          watch.cancel()
        }
      })
    }
    const active = sessions
    const controller = new AbortController()
    const cancel = (): void => {
      if (active.get(id) === watch) {
        active.delete(id)
      }
      clearTimeout(timer)
      controller.abort()
    }
    const timer = setTimeout(cancel, WATCH_LEASE_MS)
    timer.unref()
    const watch: Watch = {
      id: watchId,
      incarnationId,
      signal: controller.signal,
      isCurrent,
      cancel,
      result: arm(process.agent, controller.signal)
    }
    sessions.set(id, watch)
    try {
      if ((await watch.result) && !controller.signal.aborted && isCurrent()) {
        return 'armed'
      }
      cancel()
      return null
    } catch (error) {
      cancel()
      throw error
    }
  }
}
