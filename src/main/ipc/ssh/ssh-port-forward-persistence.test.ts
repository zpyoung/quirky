import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PortForwardEntry, SavedPortForward } from '../../../shared/ssh-types'

const h = vi.hoisted(() => {
  const saved: { portForwards?: SavedPortForward[] } = {}
  const active: PortForwardEntry[] = []
  return {
    saved,
    active,
    store: {
      getTarget: vi.fn(() => ({ id: 't1', ...saved })),
      updateTarget: vi.fn((_id: string, update: { portForwards?: SavedPortForward[] }) => {
        saved.portForwards = update.portForwards
      })
    },
    portForwardManager: { listForwards: vi.fn(() => [...active]) }
  }
})

vi.mock('../../ssh/targets/ssh-target-registry', () => ({
  getSshTargetRegistryStore: () => h.store
}))
vi.mock('./ssh-ipc-context', () => ({
  connectionManager: null,
  portForwardManager: h.portForwardManager
}))
vi.mock('./ssh-renderer-broadcast', () => ({ broadcastPortForwards: vi.fn() }))

import { persistPortForwards } from './ssh-port-forward-persistence'

const saved = (localPort: number, remotePort: number): SavedPortForward => ({
  localPort,
  remoteHost: '127.0.0.1',
  remotePort
})
const live = (localPort: number, remotePort: number): PortForwardEntry => ({
  id: `pf-${localPort}`,
  connectionId: 't1',
  localPort,
  remoteHost: '127.0.0.1',
  remotePort
})

describe('persistPortForwards', () => {
  beforeEach(() => {
    h.active.length = 0
    h.saved.portForwards = undefined
  })

  it('keeps saved forwards a restart left unrestored when one is added', () => {
    h.saved.portForwards = [saved(4100, 7860), saved(4200, 8000)]
    h.active.push(live(4300, 9000))

    persistPortForwards('t1')

    expect(h.saved.portForwards).toEqual(
      [live(4300, 9000), saved(4100, 7860), saved(4200, 8000)].map(
        ({ localPort, remoteHost, remotePort }) => ({ localPort, remoteHost, remotePort })
      )
    )
  })

  it('drops the forward the user removed but keeps the rest', () => {
    h.saved.portForwards = [saved(4100, 7860), saved(4200, 8000)]

    persistPortForwards('t1', saved(4100, 7860))

    expect(h.saved.portForwards).toEqual([saved(4200, 8000)])
  })

  it('lets a live forward replace a saved one on the same local port', () => {
    h.saved.portForwards = [saved(4100, 7860)]
    h.active.push(live(4100, 7861))

    persistPortForwards('t1', saved(4100, 7860))

    expect(h.saved.portForwards).toEqual([saved(4100, 7861)])
  })

  it('clears the saved list when nothing is left', () => {
    h.saved.portForwards = [saved(4100, 7860)]

    persistPortForwards('t1', saved(4100, 7860))

    expect(h.saved.portForwards).toBeUndefined()
  })
})
