import { describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../global-settings-types'
import type { Repo } from '../repo-types'
import type { Worktree } from './types'
import { buildKnownQuirkyWorkspaceLayouts, classifyWorktreeOwnership } from './ownership'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/projects/a/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: Date.UTC(2026, 4, 24),
    kind: 'git',
    ...overrides
  }
}

function makeWorktree(path: string): Pick<Worktree, 'path' | 'isMainWorktree'> {
  return { path, isMainWorktree: false }
}

function makeSettings(overrides: Partial<GlobalSettings> = {}): GlobalSettings {
  return {
    workspaceDir: '/global/workspaces',
    nestWorkspaces: true,
    workspaceDirHistory: [],
    ...overrides
  } as GlobalSettings
}

describe('repo-specific worktree ownership layouts', () => {
  it('lets an explicitly configured Claude base outrank the built-in scratch path', () => {
    const repo = makeRepo({ worktreeBasePath: '.claude/worktrees' })
    const settings = makeSettings()
    const worktree = makeWorktree('/projects/a/repo/.claude/worktrees/repo/feature')

    expect(
      classifyWorktreeOwnership({
        repo,
        settings,
        worktree,
        knownQuirkyLayouts: buildKnownQuirkyWorkspaceLayouts(settings, repo)
      })
    ).toBe('external')
  })

  it('keeps the same path classified as scratch without the explicit base', () => {
    const repo = makeRepo()
    const settings = makeSettings()
    expect(
      classifyWorktreeOwnership({
        repo,
        settings,
        worktree: makeWorktree('/projects/a/repo/.claude/worktrees/repo/feature'),
        knownQuirkyLayouts: buildKnownQuirkyWorkspaceLayouts(settings, repo)
      })
    ).toBe('agent-scratch')
  })

  it('resolves the same relative base path from each repo root', () => {
    const settings = makeSettings()
    const repoA = makeRepo({ path: '/projects/a/repo', worktreeBasePath: '../worktrees' })
    const repoB = makeRepo({ path: '/projects/b/repo', worktreeBasePath: '../worktrees' })

    expect(buildKnownQuirkyWorkspaceLayouts(settings, repoA)[0]).toEqual({
      path: '/projects/a/worktrees',
      nestWorkspaces: true
    })
    expect(buildKnownQuirkyWorkspaceLayouts(settings, repoB)[0]).toEqual({
      path: '/projects/b/worktrees',
      nestWorkspaces: true
    })
    expect(
      classifyWorktreeOwnership({
        repo: repoA,
        settings,
        worktree: makeWorktree('/projects/a/worktrees/repo/feature'),
        knownQuirkyLayouts: buildKnownQuirkyWorkspaceLayouts(settings, repoA)
      })
    ).toBe('external')
    expect(
      classifyWorktreeOwnership({
        repo: repoB,
        settings,
        worktree: makeWorktree('/projects/a/worktrees/repo/feature'),
        knownQuirkyLayouts: buildKnownQuirkyWorkspaceLayouts(settings, repoB)
      })
    ).toBe('external')
  })

  it('resolves an absolute base path as its own layout', () => {
    const repo = makeRepo({
      path: '/home/jin/src/repo',
      worktreeBasePath: '/home/jin/src/.quirky-worktrees'
    })
    const settings = makeSettings()
    const layouts = buildKnownQuirkyWorkspaceLayouts(settings, repo)

    expect(layouts[0]).toEqual({
      path: '/home/jin/src/.quirky-worktrees',
      nestWorkspaces: true
    })
    expect(
      classifyWorktreeOwnership({
        repo,
        settings,
        worktree: makeWorktree('/home/jin/src/.quirky-worktrees/repo/feature'),
        knownQuirkyLayouts: layouts
      })
    ).toBe('external')
  })

  it('includes relative global layouts for SSH repos without applying absolute desktop paths', () => {
    const repo = makeRepo({ path: '/remote/repo', connectionId: 'ssh-1' })
    const relativeSettings = makeSettings({ workspaceDir: '../worktrees' })
    const absoluteSettings = makeSettings({ workspaceDir: '/local/worktrees' })

    expect(buildKnownQuirkyWorkspaceLayouts(relativeSettings, repo)[0]).toEqual({
      path: '/remote/worktrees',
      nestWorkspaces: true
    })
    expect(
      buildKnownQuirkyWorkspaceLayouts(absoluteSettings, repo).some(
        (layout) => layout.path === '/local/worktrees'
      )
    ).toBe(false)
  })
})
