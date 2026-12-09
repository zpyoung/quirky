import { useEffect, useSyncExternalStore } from 'react'
import { createDeviceDraft, type DeviceDraft } from './device-draft'
import { deviceRowKey } from './device-rows'

export function createDurableFieldStore<T>(args: {
  namespace: string
  empty: T
  decode: (stored: unknown) => T | undefined
  encode?: (value: T) => unknown
}) {
  type RecordState = { value: T; touched: boolean; row: DeviceDraft }
  const records = new Map<string, RecordState>()
  const listeners = new Set<() => void>()
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  function publish(): void {
    for (const listener of listeners) {
      listener()
    }
  }
  function get(scope: string) {
    const current = records.get(scope)
    if (current) {
      return current
    }
    const record: RecordState = {
      value: args.empty,
      touched: false,
      row: createDeviceDraft({
        hostId: scope.split('\0', 1)[0] ?? '',
        key: deviceRowKey(args.namespace, scope),
        snapshot: () =>
          Object.is(record.value, args.empty)
            ? null
            : args.encode
              ? args.encode(record.value)
              : record.value,
        restore: (stored) => {
          if (!record.touched) {
            const value = args.decode(stored)
            if (value !== undefined) {
              record.value = value
              publish()
            }
          }
        }
      })
    }
    records.set(scope, record)
    return record
  }
  return {
    useValue(scope: string | null): T {
      useEffect(() => {
        if (scope) {
          void get(scope).row.load()
        }
      }, [scope])
      const snapshot = () => (scope ? records.get(scope)?.value : undefined) ?? args.empty
      return useSyncExternalStore(subscribe, snapshot, snapshot)
    },
    update(scope: string, update: (previous: T) => T, immediate = false): void {
      const record = get(scope)
      record.touched = true
      const next = update(record.value)
      if (!Object.is(next, record.value)) {
        record.value = next
        publish()
      }
      if (immediate) {
        void record.row.flush()
      } else {
        record.row.save()
      }
    }
  }
}
