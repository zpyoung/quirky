import type { EventEmitter } from 'node:events'

// A JS handler for these faults can return a libuv thread to the same faulting instruction.
const FAULT_SIGNALS: ReadonlySet<string | symbol> = new Set([
  'SIGTRAP',
  'SIGABRT',
  'SIGIOT',
  'SIGSYS',
  'SIGILL',
  'SIGBUS',
  'SIGFPE',
  'SIGSEGV'
])
const LISTENER_METHODS = [
  'on',
  'addListener',
  'once',
  'prependListener',
  'prependOnceListener'
] as const

export function installFatalSignalListenerGuard(target: EventEmitter = process): void {
  // proper-lockfile's exit handler may already have registered during static imports.
  for (const signal of FAULT_SIGNALS) {
    target.removeAllListeners(signal)
  }
  for (const method of LISTENER_METHODS) {
    const original = target[method]
    Object.defineProperty(target, method, {
      configurable: true,
      writable: true,
      value(this: EventEmitter, event: string | symbol, listener: (...args: unknown[]) => void) {
        return FAULT_SIGNALS.has(event) ? this : original.call(this, event, listener)
      }
    })
  }
}
