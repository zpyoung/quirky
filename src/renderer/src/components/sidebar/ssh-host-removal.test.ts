import { describe, expect, it, vi } from 'vitest'
import { removeSshHostAndWorkspaces, type SshHostRemovalApi } from './ssh-host-removal'

function makeApi(checkError?: Error): SshHostRemovalApi & {
  removeTarget: ReturnType<typeof vi.fn>
  checkRemoveTarget: ReturnType<typeof vi.fn>
} {
  return {
    removeTarget: vi.fn(async () => undefined),
    checkRemoveTarget: vi.fn(async () => {
      if (checkError) {
        throw checkError
      }
    })
  }
}

describe('removeSshHostAndWorkspaces', () => {
  it('forgets nothing when main refuses the host', async () => {
    const api = makeApi(new Error('Quirky runs on this host.'))
    const clearWorkspaces = vi.fn(async () => ({ failedIds: [] }))

    await expect(
      removeSshHostAndWorkspaces({
        targetId: 'ssh-1',
        clearWorkspaces,
        isCancelled: () => false,
        api
      })
    ).rejects.toThrow('Quirky runs on this host.')
    expect(clearWorkspaces).not.toHaveBeenCalled()
    expect(api.removeTarget).not.toHaveBeenCalled()
  })

  it('checks, forgets the workspaces, then removes the host', async () => {
    const api = makeApi()
    const order: string[] = []
    api.checkRemoveTarget.mockImplementation(async () => void order.push('check'))
    api.removeTarget.mockImplementation(async () => void order.push('remove'))

    const result = await removeSshHostAndWorkspaces({
      targetId: 'ssh-1',
      clearWorkspaces: async () => {
        order.push('clear')
        return { failedIds: [] }
      },
      isCancelled: () => false,
      api
    })

    expect(result).toEqual({ removed: true })
    expect(order).toEqual(['check', 'clear', 'remove'])
  })

  it('keeps the host when some workspaces fail to clear', async () => {
    const api = makeApi()

    const result = await removeSshHostAndWorkspaces({
      targetId: 'ssh-1',
      clearWorkspaces: async () => ({ failedIds: ['w1'] }),
      isCancelled: () => false,
      api
    })

    expect(result).toEqual({ removed: false, failedIds: ['w1'] })
    expect(api.removeTarget).not.toHaveBeenCalled()
  })

  it('drops an attempt whose dialog closed while main was checking', async () => {
    const api = makeApi()
    const clearWorkspaces = vi.fn(async () => ({ failedIds: [] }))

    const result = await removeSshHostAndWorkspaces({
      targetId: 'ssh-1',
      clearWorkspaces,
      isCancelled: () => true,
      api
    })

    expect(result).toEqual({ removed: false, cancelled: true })
    expect(clearWorkspaces).not.toHaveBeenCalled()
    expect(api.removeTarget).not.toHaveBeenCalled()
  })

  it('removes without a preflight when no workspaces are being forgotten', async () => {
    const api = makeApi()

    await removeSshHostAndWorkspaces({
      targetId: 'ssh-1',
      clearWorkspaces: null,
      isCancelled: () => false,
      api
    })

    expect(api.checkRemoveTarget).not.toHaveBeenCalled()
    expect(api.removeTarget).toHaveBeenCalledWith({ id: 'ssh-1' })
  })
})
