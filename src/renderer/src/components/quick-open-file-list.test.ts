import { describe, expect, it } from 'vitest'
import type { Worktree } from '../../../shared/worktree/types'
import { buildExcludePathPrefixes } from '../../../shared/quick-open-filter'
import {
  getRuntimeFileListTarget,
  getNestedWorktreeExcludeRequest
} from './quick-open-file-list-target'
import { getNestedWorktreeExcludePaths, isNestedWorktreePath } from './quick-open-nested-worktrees'

function makeWorktree(id: string, path: string): Worktree {
  return {
    id,
    repoId: 'repo-1',
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path,
    head: 'HEAD',
    branch: 'main',
    isBare: false,
    isMainWorktree: false
  }
}

describe('quick-open nested worktree excludes', () => {
  it('treats only paths below the parent folder as nested', () => {
    expect(isNestedWorktreePath('/work/repo', '/work/repo/packages/app')).toBe(true)
    expect(isNestedWorktreePath('/work/repo', '/work/repo2')).toBe(false)
  })

  it('excludes nested worktrees but not siblings from Quick Open scans', () => {
    expect(
      getNestedWorktreeExcludePaths('root', '/work/repo', [
        makeWorktree('root', '/work/repo'),
        makeWorktree('nested', '/work/repo/packages/app'),
        makeWorktree('sibling', '/work/repo2')
      ])
    ).toEqual(['/work/repo/packages/app'])
  })

  it('keeps newline-containing nested worktree paths intact for listFiles requests', () => {
    const request = getNestedWorktreeExcludeRequest('root', '/tmp/repo', [
      makeWorktree('root', '/tmp/repo'),
      makeWorktree('nested', '/tmp/repo/linked\nworktree')
    ])

    expect(request.paths).toEqual(['/tmp/repo/linked\nworktree'])
    expect(request.key).toBe('["/tmp/repo/linked\\nworktree"]')
    expect(buildExcludePathPrefixes('/tmp/repo', request.paths)).toEqual(['linked\nworktree'])
  })

  it('can list files for folder workspaces resolved outside registered repo worktrees', () => {
    const folderWorkspace = makeWorktree('folder:workspace-1', '/Users/jenkei/test')
    const target = getRuntimeFileListTarget(folderWorkspace.id, folderWorkspace.path, [])

    expect(target).toEqual({
      canList: true,
      excludeRequest: { paths: [], key: '[]' },
      worktreePath: '/Users/jenkei/test'
    })
  })
})
