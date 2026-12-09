// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { shouldIgnoreFileExplorerKeyTarget } from './useFileExplorerKeys'

describe('shouldIgnoreFileExplorerKeyTarget', () => {
  it('ignores input targets so text editing does not trigger explorer shortcuts', () => {
    expect(shouldIgnoreFileExplorerKeyTarget(document.createElement('input'))).toBe(true)
  })

  it('ignores filter buttons marked outside the explorer row keyboard scope', () => {
    const filter = document.createElement('div')
    filter.dataset.ignoreFileExplorerKeys = 'true'
    const button = document.createElement('button')
    filter.append(button)

    expect(shouldIgnoreFileExplorerKeyTarget(button)).toBe(true)
  })
})

const { rejectAppStoreAccess } = vi.hoisted(() => ({
  rejectAppStoreAccess: vi.fn(() => {
    throw new Error('Pure helper tests must not access the app store')
  })
}))

vi.mock('@/store', () => ({
  useAppStore: Object.assign(rejectAppStoreAccess, {
    getState: rejectAppStoreAccess,
    getInitialState: rejectAppStoreAccess,
    setState: rejectAppStoreAccess,
    subscribe: rejectAppStoreAccess
  })
}))

afterEach(() => {
  expect(rejectAppStoreAccess).not.toHaveBeenCalled()
})
