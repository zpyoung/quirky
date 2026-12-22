import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { recordHostDescriptor, resetHostDescriptorStoreForTests } from './host-descriptor-store'
import { useHostDisplay, type HostDisplaySource } from './use-host-display'

function renderDisplay(host: HostDisplaySource) {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { current } = mountHook(useHostDisplay, host)
  consoleError.mockRestore()
  return current
}

describe('useHostDisplay', () => {
  afterEach(() => {
    resetHostDescriptorStoreForTests()
  })

  it('keeps a label that arrives without identity fields above the live machine name', () => {
    // The web page receives only the app's resolved `name`, which may be the user's rename.
    recordHostDescriptor('desk', { machineName: 'm4airs-Air', platform: 'darwin' })
    expect(renderDisplay({ id: 'desk', name: 'Windows-Low Spec' })).toEqual({
      title: 'Windows-Low Spec',
      descriptorLine: 'macOS · m4airs-Air'
    })
  })

  it('lets the live machine name replace a generated name that arrives without identity fields', () => {
    recordHostDescriptor('desk', { machineName: 'm4airs-Air', platform: 'darwin' })
    expect(renderDisplay({ id: 'desk', name: 'Host 2' })?.title).toBe('m4airs-Air')
  })

  it('follows a desktop rename past a stored machine name that arrives with its identity fields', () => {
    recordHostDescriptor('desk', { machineName: 'Brennans-M4', platform: 'darwin' })
    expect(
      renderDisplay({
        id: 'desk',
        name: 'm4airs-Air',
        lastKnownMachineName: 'm4airs-Air',
        lastKnownHostPlatform: 'darwin'
      })
    ).toEqual({ title: 'Brennans-M4', descriptorLine: 'macOS' })
  })
})
