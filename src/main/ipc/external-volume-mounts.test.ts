import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onExternalVolumesMounted } from './external-volume-mounts'

const { watcher, watch, readdir, lstat } = vi.hoisted(() => ({
  watcher: { close: vi.fn(), on: vi.fn() },
  watch: vi.fn(),
  readdir: vi.fn(),
  lstat: vi.fn()
}))
vi.mock('node:fs', () => ({ watch }))
vi.mock('node:fs/promises', () => ({ readdir, lstat }))

describe.skipIf(process.platform !== 'darwin')('external volume observation', () => {
  let unsubscribe: (() => void) | undefined
  afterEach(() => {
    unsubscribe?.()
    vi.clearAllMocks()
  })

  it('reports an arriving replacement despite an unchanged mount name', async () => {
    const events = new EventEmitter()
    watch.mockImplementation((_path, _options, callback: () => void) => {
      events.on('change', callback)
      return watcher
    })
    readdir.mockResolvedValue([{ name: 'Data', isDirectory: () => true }])
    const stats = (dev: bigint) => ({ dev, ino: 2n, birthtimeNs: 3n, isDirectory: () => true })
    lstat.mockResolvedValue(stats(1n))
    const mounts: string[][] = []
    unsubscribe = onExternalVolumesMounted((paths) => mounts.push([...paths]))
    await setImmediate()

    events.emit('change')
    await setImmediate()
    expect(mounts).toEqual([['/Volumes/Data']])

    lstat.mockResolvedValue(stats(5n))
    events.emit('change')
    await setImmediate()
    expect(mounts).toEqual([['/Volumes/Data'], ['/Volumes/Data']])
  })
})
