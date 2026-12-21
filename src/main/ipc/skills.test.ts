import { beforeEach, describe, expect, it, vi } from 'vitest'

const { handleMock, inventorySkillFreshnessMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  inventorySkillFreshnessMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '9.9.9-test'
  },
  ipcMain: {
    handle: handleMock
  }
}))

vi.mock('./skill-ipc-main-window', () => ({
  handleMainWindowSkillIpc: (channel: string, handler: unknown) => handleMock(channel, handler)
}))

vi.mock('../skills/skill-freshness-inventory', () => ({
  inventorySkillFreshness: inventorySkillFreshnessMock
}))

import { registerSkillsHandlers } from './skills'

describe('registerSkillsHandlers', () => {
  const repos = [{ id: 'repo-1', path: '/Users/alice/repo' }]
  const store = {
    getRepos: vi.fn(() => repos)
  }

  beforeEach(() => {
    handleMock.mockReset()
    inventorySkillFreshnessMock.mockResolvedValue({
      schemaVersion: 1,
      installations: [],
      eligibleUpdateNames: [],
      scanIssues: [],
      scannedAt: 1
    })
  })

  function registeredHandler(
    channel: string
  ): (event: unknown, ...args: unknown[]) => Promise<unknown> {
    registerSkillsHandlers(store as never)
    const handler = handleMock.mock.calls.find((entry: unknown[]) => entry[0] === channel)?.[1]
    if (typeof handler !== 'function') {
      throw new Error(`${channel} handler was not registered`)
    }
    return handler
  }

  it('refuses an unattended update requested by an older renderer', async () => {
    await expect(
      registeredHandler('skills:startUpdateRun')(null, ['quirky-cli'], {
        expectedStates: { 'quirky-cli': 'old' }
      })
    ).resolves.toEqual({ started: false, reason: 'state-changed' })
  })

  it('keeps freshness inventory local and read-only over known repositories', async () => {
    await registeredHandler('skills:freshnessInventory')(null)

    expect(inventorySkillFreshnessMock).toHaveBeenCalledWith({ repos })
  })
})
