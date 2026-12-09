import { describe, expect, it, vi } from 'vitest'
import { extractTerminalFileLinks } from '@/lib/terminal-links'
import type * as FilePathMappingModule from './terminal-file-path-mapping'
import {
  mayCheckFileLinkTargetUnprompted,
  resolveFileLinkTarget,
  type FileLinkHost
} from './terminal-file-link-target'

const routing = vi.hoisted(() => {
  const state: { connectionId?: string } = {}
  return state
})

vi.mock('./terminal-file-path-mapping', async (importOriginal) => ({
  ...(await importOriginal<typeof FilePathMappingModule>()),
  getTerminalFileContext: (worktreeId: string, worktreePath: string) => ({
    target: { kind: 'local' },
    worktreeId,
    worktreePath,
    connectionId: routing.connectionId
  })
}))
vi.mock('./terminal-worktree-path-link', () => ({
  resolveKnownWorktreeRootPathLink: () => null
}))

function mayCheck(pathText: string, workspace: string): boolean {
  const link = extractTerminalFileLinks(pathText).find(
    (candidate) => candidate.startIndex === 0 && candidate.endIndex === pathText.length
  )
  const host: FileLinkHost = { cwd: workspace, worktreeId: 'wt-1', worktreePath: workspace }
  const target = link ? resolveFileLinkTarget(link, host) : null
  if (!target) {
    throw new Error(`no target for ${pathText}`)
  }
  return mayCheckFileLinkTargetUnprompted(target, host)
}

describe('resolveFileLinkTarget', () => {
  it('links a folder printed with a trailing slash like the same folder without one', () => {
    const host: FileLinkHost = {
      cwd: '/Users/u/project',
      worktreeId: 'wt',
      worktreePath: '/Users/u/project'
    }
    const targetFor = (text: string) => {
      const [link] = extractTerminalFileLinks(text)
      expect(link?.pathText).toBe(text)
      return resolveFileLinkTarget(link!, host)
    }
    expect(targetFor('/Users/u/Downloads/')).not.toBeNull()
    expect(targetFor('/Users/u/Downloads/')).toEqual(targetFor('/Users/u/Downloads'))
  })
})

describe('mayCheckFileLinkTargetUnprompted', () => {
  it('refuses a network share outside the workspace, on this machine or over SSH', () => {
    for (const connectionId of [undefined, 'ssh-1']) {
      routing.connectionId = connectionId
      try {
        for (const workspace of [String.raw`C:\Users\me\repo`, '/home/me/repo']) {
          expect(mayCheck(String.raw`\\evil.example\share\a.ts`, workspace)).toBe(false)
          expect(mayCheck('//evil.example/share/notes.md', workspace)).toBe(false)
        }
        expect(mayCheck('src/a.ts', '/home/me/repo')).toBe(true)
      } finally {
        routing.connectionId = undefined
      }
    }
  })

  it('allows paths inside a workspace on a network share', () => {
    expect(mayCheck('src/a.ts', String.raw`C:\Users\me\repo`)).toBe(true)
    expect(mayCheck('src/a.ts', String.raw`\\FileServer\share\repo`)).toBe(true)
    expect(
      mayCheck(String.raw`\\FILESERVER\Share\repo\src\a.ts`, String.raw`\\fileserver\share\repo`)
    ).toBe(true)
  })

  it("allows only the workspace's own WSL distro", () => {
    const wslWorkspace = String.raw`\\wsl.localhost\Ubuntu\home\me\repo`
    expect(mayCheck('/home/me/repo/a.ts', wslWorkspace)).toBe(true)
    expect(mayCheck(String.raw`\\wsl.localhost\ubuntu\etc\hosts.txt`, wslWorkspace)).toBe(true)
    expect(mayCheck(String.raw`\\wsl.localhost\Debian\etc\hosts.txt`, wslWorkspace)).toBe(false)
    expect(mayCheck('//wsl.localhost/../evil/share/a.ts', wslWorkspace)).toBe(false)
    expect(
      mayCheck(String.raw`\\wsl.localhost\Debian\etc\hosts.txt`, String.raw`C:\Users\me\repo`)
    ).toBe(false)
  })
})

describe('a paired terminal ~ link', () => {
  function target(pathText: string, host: Partial<FileLinkHost> = {}) {
    const link = extractTerminalFileLinks(pathText).find(
      (candidate) => candidate.startIndex === 0 && candidate.endIndex === pathText.length
    )
    if (!link) {
      throw new Error(`no link for ${pathText}`)
    }
    return resolveFileLinkTarget(link, {
      cwd: '/srv/repo',
      worktreeId: 'wt-1',
      worktreePath: '/srv/repo',
      runtimeEnvironmentId: 'env-1',
      homeOnHost: true,
      ...host
    })
  }

  it('stays ~ for its host to expand, with the separators after it collapsed', () => {
    expect(target('~/work/a.ts')?.absolutePath).toBe('~/work/a.ts')
    expect(target('~//work/a.ts')?.absolutePath).toBe('~/work/a.ts')
  })

  it('links a folder only when the host answers with a workspace root', () => {
    expect(target('~/proj/')).toMatchObject({ hostWorkspaceRootOnly: true })
  })

  it('keeps client-side expansion for chats, panes with their own HOME and SSH homes', () => {
    expect(target('~/work/a.ts', { homeOnHost: false, homePath: '/Users/me' })?.absolutePath).toBe(
      '/Users/me/work/a.ts'
    )
    expect(target('~/work/a.ts', { homePath: '/Users/me' })?.absolutePath).toBe(
      '/Users/me/work/a.ts'
    )
    routing.connectionId = 'ssh-1'
    try {
      expect(target('~/work/a.ts', { homePath: '/Users/me' })?.absolutePath).not.toBe('~/work/a.ts')
    } finally {
      routing.connectionId = undefined
    }
  })
})
