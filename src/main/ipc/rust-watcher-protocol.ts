import type { WatcherProcessEvent, WatcherToHostMessage } from './parcel-watcher-process-protocol'

export const RUST_WATCHER_PROTOCOL_VERSION = 1

export type RustWatcherPing = { op: 'ping'; id: number }

export type RustWatcherFrame =
  | WatcherToHostMessage
  | { op: 'hello'; version: number }
  | { op: 'pong'; id: number }

function isPositiveSafeId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isWatcherEvent(value: unknown): value is WatcherProcessEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    (value.type === 'create' || value.type === 'update' || value.type === 'delete') &&
    'path' in value &&
    typeof value.path === 'string' &&
    (!('isDirectory' in value) || typeof value.isDirectory === 'boolean')
  )
}

function isRustWatcherFrame(value: unknown): value is RustWatcherFrame {
  if (typeof value !== 'object' || value === null || !('op' in value)) {
    return false
  }

  switch (value.op) {
    case 'hello':
      return (
        'version' in value && typeof value.version === 'number' && Number.isFinite(value.version)
      )
    case 'delivery-health':
      return (
        'state' in value &&
        (value.state === 'healthy' || value.state === 'stalled' || value.state === 'unknown')
      )
    case 'pong':
    case 'subscribe-started':
    case 'subscribed':
    case 'overflow':
    case 'cancel-requires-restart':
    case 'unsubscribed':
      return 'id' in value && isPositiveSafeId(value.id)
    case 'subscribe-failed':
    case 'watch-error':
    case 'unsubscribe-failed':
      return (
        'id' in value &&
        isPositiveSafeId(value.id) &&
        'message' in value &&
        typeof value.message === 'string'
      )
    case 'events':
      return (
        'id' in value &&
        isPositiveSafeId(value.id) &&
        'events' in value &&
        Array.isArray(value.events) &&
        value.events.every(isWatcherEvent)
      )
    default:
      return false
  }
}

export function parseRustWatcherFrame(line: string): RustWatcherFrame | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  return isRustWatcherFrame(value) ? value : null
}
