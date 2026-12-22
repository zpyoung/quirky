import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it } from 'vitest'
import { mountHook, mountTree } from '../test-support/mounted-react'
import {
  recordHostDescriptor,
  resetHostDescriptorStoreForTests,
  useHostDescriptor,
  type HostMachineDescriptor
} from './host-descriptor-store'

function record(hostId: string, descriptor: HostMachineDescriptor): void {
  act(() => recordHostDescriptor(hostId, descriptor))
}

const DESK: HostMachineDescriptor = { machineName: 'Desk', platform: 'darwin' }

describe('host descriptor store', () => {
  beforeEach(() => {
    resetHostDescriptorStoreForTests()
  })

  it('has nothing to show before the host answers a status read', () => {
    expect(mountHook(useHostDescriptor, 'host-1').current).toBeNull()
  })

  it('publishes the latest reply, including one that omitted both fields', () => {
    const row = mountHook(useHostDescriptor, 'host-1')
    record('host-1', { machineName: 'Old', platform: 'linux' })
    expect(row.current).toEqual({ machineName: 'Old', platform: 'linux' })

    record('host-1', { machineName: null, platform: null })
    expect(row.current).toEqual({ machineName: null, platform: null })
  })

  it('does not re-render for an unchanged reply', () => {
    recordHostDescriptor('host-1', DESK)
    const row = mountHook(useHostDescriptor, 'host-1')
    const renders = row.renders.length
    record('host-1', { ...DESK })

    expect(row.renders).toHaveLength(renders)
  })

  it("does not re-render another host's row", () => {
    const seen: string[] = []
    function Row({ hostId }: { hostId: string }): null {
      useHostDescriptor(hostId)
      seen.push(hostId)
      return null
    }
    mountTree(
      createElement(
        'rows',
        null,
        createElement(Row, { hostId: 'host-1' }),
        createElement(Row, { hostId: 'host-2' })
      )
    )
    const host2Renders = seen.filter((id) => id === 'host-2').length
    record('host-1', DESK)

    expect(seen.filter((id) => id === 'host-2')).toHaveLength(host2Renders)
  })
})
