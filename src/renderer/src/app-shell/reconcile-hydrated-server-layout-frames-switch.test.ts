import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reconcileHydratedWorkspaceTabModels } from './reconcile-hydrated-workspace-tab-models'

const hoisted = vi.hoisted(() => ({
  showServerLayoutFrames: vi.fn(),
  showStartupLayoutFrames: vi.fn()
}))
vi.mock('../runtime/server-layout-frames', () => ({
  showServerLayoutFrames: hoisted.showServerLayoutFrames
}))
vi.mock('../runtime/workspace-layout-frame-sync', () => ({
  showStartupLayoutFrames: hoisted.showStartupLayoutFrames
}))
vi.mock('../runtime/sleeping-records-to-layout-owner', () => ({
  followSleepingRecordsInLayoutOwner: vi.fn()
}))

describe('paired servers’ layout streams at restore', () => {
  beforeEach(() => {
    hoisted.showServerLayoutFrames.mockReset()
    hoisted.showStartupLayoutFrames.mockReset()
  })

  it('open once restore finishes', () => {
    reconcileHydratedWorkspaceTabModels({ tabsByWorktree: { 'wt-a': [] } }, vi.fn())
    expect(hoisted.showStartupLayoutFrames).toHaveBeenCalledTimes(1)
    expect(hoisted.showServerLayoutFrames).toHaveBeenCalledTimes(1)
  })
})
