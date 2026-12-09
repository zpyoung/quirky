import { readDeviceRow, writeDeviceRow } from './device-rows'
import { onAppLeavingForeground } from './app-foreground'

const pending = new Set<() => void>()

export function flushDeviceDrafts(): void {
  for (const flush of pending) {
    flush()
  }
}

onAppLeavingForeground(flushDeviceDrafts)

export type DeviceDraft = {
  load(): Promise<void>
  flush(): Promise<boolean>
  save(): void
}

export function createDeviceDraft<T>(args: {
  hostId: string
  key: string
  snapshot: () => T | null
  restore: (value: unknown) => void
}): DeviceDraft {
  let loading: Promise<void> | undefined
  let loaded = false
  let tail = Promise.resolve(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  function load(): Promise<void> {
    if (loaded) {
      return Promise.resolve()
    }
    loading ??= readDeviceRow(args.hostId, 'draft', args.key)
      .then((read) => {
        if (read.ok) {
          loaded = true
          if (read.value != null) {
            args.restore(read.value)
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        loading = undefined
      })
    return loading
  }
  function flush(): Promise<boolean> {
    clearTimeout(timer)
    timer = undefined
    pending.delete(flushPending)
    tail = tail
      .then(async () => {
        await load()
        return loaded && writeDeviceRow(args.hostId, 'draft', args.key, args.snapshot())
      })
      .catch(() => false)
    return tail
  }
  function flushPending(): void {
    void flush()
  }
  return {
    load,
    flush,
    save() {
      clearTimeout(timer)
      pending.add(flushPending)
      timer = setTimeout(flushPending, 180)
    }
  }
}
