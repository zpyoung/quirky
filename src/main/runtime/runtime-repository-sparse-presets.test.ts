import { describe, expect, it, vi } from 'vitest'
import type { SparsePreset } from '../../shared/worktree/create-types'
import { RuntimeRepositorySparsePresets } from './runtime-repository-sparse-presets'

const repo = { id: 'repo-1', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }

function createPresets(existing: SparsePreset[] = []) {
  const store = {
    getSparsePresets: vi.fn(() => existing),
    saveSparsePreset: vi.fn((preset: SparsePreset) => preset),
    removeSparsePreset: vi.fn(),
    getSettings: () => ({})
  }
  const presets = new RuntimeRepositorySparsePresets({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: presets read only these store methods.
    getStore: () => store as never,
    resolveRepo: async () => repo
  })
  return { store, presets }
}

describe('runtime sparse presets', () => {
  it('normalizes and de-duplicates saved directories', async () => {
    const { presets } = createPresets()

    await expect(
      presets.save('repo-1', {
        name: '  Web preset  ',
        directories: [' packages/web ', 'apps\\api\\', 'packages/web/', '.', '']
      })
    ).resolves.toMatchObject({
      repoId: 'repo-1',
      name: 'Web preset',
      directories: ['packages/web', 'apps/api']
    })
  })

  it('preserves createdAt and id when editing an existing preset', async () => {
    const { presets } = createPresets([
      {
        id: 'preset-1',
        repoId: 'repo-1',
        name: 'Old',
        directories: ['packages/old'],
        createdAt: 123,
        updatedAt: 123
      }
    ])

    await expect(
      presets.save('repo-1', { id: 'preset-1', name: 'New', directories: ['packages/new'] })
    ).resolves.toMatchObject({ id: 'preset-1', name: 'New', createdAt: 123 })
  })

  it.each([
    ['Web', ['../secrets'], 'Preset directories must be repo-relative paths.'],
    ['   ', ['packages/web'], 'Preset name is required.'],
    ['Web', ['.', ''], 'Preset must have at least one directory.'],
    ['Web', ['packages/web', '/Users/me/repo'], 'Preset directories must be repo-relative paths.']
  ])('rejects %j %j before persistence', async (name, directories, message) => {
    const { store, presets } = createPresets()

    await expect(presets.save('repo-1', { name, directories })).rejects.toThrow(message)
    expect(store.saveSparsePreset).not.toHaveBeenCalled()
  })
})
