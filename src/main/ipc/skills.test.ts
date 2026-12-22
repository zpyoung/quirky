import { beforeEach, describe, expect, it, vi } from 'vitest'

const { handleMock, discoverSkillsMock, inventorySkillFreshnessMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  discoverSkillsMock: vi.fn(),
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

vi.mock('../skills/discovery', () => ({
  discoverSkills: discoverSkillsMock,
  clearSkillRootScanCache: vi.fn()
}))

vi.mock('../skills/skill-freshness-inventory', () => ({
  inventorySkillFreshness: inventorySkillFreshnessMock
}))

import { registerSkillsHandlers } from './skills'
import { clearSkillDiscoveryCaches } from '../skills/skill-discovery-target'

describe('registerSkillsHandlers', () => {
  const repos = [{ id: 'repo-1', path: '/home/alice/repo' }]
  const store = {
    getRepos: vi.fn(() => repos)
  }

  beforeEach(() => {
    clearSkillDiscoveryCaches()
    handleMock.mockReset()
    discoverSkillsMock.mockReset()
    discoverSkillsMock.mockResolvedValue({ skills: [], sources: [], scannedAt: 1 })
    inventorySkillFreshnessMock.mockResolvedValue({
      schemaVersion: 1,
      installations: [],
      eligibleUpdateNames: [],
      scanIssues: [],
      scannedAt: 1
    })
  })

  function getDiscoverHandler() {
    registerSkillsHandlers(store as never)
    const call = handleMock.mock.calls.find((entry: unknown[]) => entry[0] === 'skills:discover')
    if (!call) {
      throw new Error('skills:discover handler was not registered')
    }
    return call[1] as (_event: unknown, target?: unknown) => Promise<unknown>
  }

  function getFreshnessHandler() {
    registerSkillsHandlers(store as never)
    const call = handleMock.mock.calls.find(
      (entry: unknown[]) => entry[0] === 'skills:freshnessInventory'
    )
    if (!call) {
      throw new Error('skills:freshnessInventory handler was not registered')
    }
    return call[1] as (_event: unknown) => Promise<unknown>
  }

  it('refuses an unattended update requested by an older renderer', async () => {
    registerSkillsHandlers(store as never)
    const handler: unknown = handleMock.mock.calls.find(
      (entry: unknown[]) => entry[0] === 'skills:startUpdateRun'
    )?.[1]
    if (typeof handler !== 'function') {
      throw new Error('skills:startUpdateRun handler was not registered')
    }
    await expect(
      handler(null, ['quirky-cli'], { expectedStates: { 'quirky-cli': 'old' } })
    ).resolves.toEqual({ started: false, reason: 'state-changed' })
  })

  it('scopes host skill discovery to the active workspace cwd when provided', async () => {
    const handler = getDiscoverHandler()

    await handler(null, { cwd: '/repo/worktree' })

    expect(discoverSkillsMock).toHaveBeenCalledWith({
      repos: [],
      cwd: '/repo/worktree',
      refresh: false
    })
  })

  it('keeps freshness inventory local and read-only over known repositories', async () => {
    const handler = getFreshnessHandler()

    await handler(null)

    expect(inventorySkillFreshnessMock).toHaveBeenCalledWith({ repos })
  })
})
