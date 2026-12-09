import type { ChildProcess } from 'node:child_process'
import type { HostToWatcherMessage } from './parcel-watcher-process-protocol'

type RustWatcherSend = (message: HostToWatcherMessage) => void
const sidecarSends = new WeakMap<ChildProcess, RustWatcherSend>()

export function registerRustWatcherSend(child: ChildProcess, send: RustWatcherSend): void {
  sidecarSends.set(child, send)
}

export function isWatcherChildConnected(proc: ChildProcess | null): proc is ChildProcess {
  if (!proc || proc.killed || proc.exitCode !== null || proc.signalCode !== null) {
    return false
  }
  return typeof proc.send === 'function'
    ? proc.connected
    : proc.stdin?.writable === true && !proc.stdin.destroyed
}

export function sendToWatcherChild(proc: ChildProcess, message: HostToWatcherMessage): void {
  if (!isWatcherChildConnected(proc)) {
    return
  }
  try {
    if (typeof proc.send === 'function') {
      proc.send(message)
    } else {
      sidecarSends.get(proc)?.(message)
    }
  } catch {
    // The child's exit handler owns recovery after its IPC or stdio closes.
  }
}
