import type { ChildProcess } from 'node:child_process'

export function childProcessHasExited(child: ChildProcess): boolean {
  return child.exitCode != null || child.signalCode != null
}

export function killRoot(child: ChildProcess, signal?: NodeJS.Signals): void {
  try {
    child.kill(signal)
  } catch {}
}

export function unrefTimeout(callback: () => void, delay: number) {
  const timer = setTimeout(callback, delay)
  timer.unref?.()
  return timer
}
