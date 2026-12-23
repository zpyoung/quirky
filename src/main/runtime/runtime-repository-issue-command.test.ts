import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as issueCommandFile from '../issue-command-file'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRepositoryIssueCommand } from './runtime-repository-issue-command'

const mocks = vi.hoisted(() => ({ localCheck: vi.fn() }))

vi.mock('../git/check-ignored-paths', () => ({ checkIgnoredPaths: mocks.localCheck }))

describe('SSH issue command', () => {
  const repo = {
    id: 'repo-ssh',
    path: '/remote/repo',
    displayName: 'remote',
    badgeColor: '#000',
    addedAt: 0,
    connectionId: 'conn-1'
  }
  const commands = new RuntimeRepositoryIssueCommand({
    resolveRepo: async () => repo
  })

  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('reads as unavailable and never reads this machine', async () => {
    const read = vi.spyOn(issueCommandFile, 'readIssueCommand')
    await expect(commands.read(repo.id)).resolves.toEqual({
      status: 'error',
      localContent: null,
      sharedContent: null,
      effectiveContent: null,
      localFilePath: '/remote/repo/.quirky/issue-command',
      source: 'none'
    })
    expect(read).not.toHaveBeenCalled()
    read.mockRestore()
  })

  it('refuses a write instead of writing this machine', async () => {
    const write = vi.spyOn(issueCommandFile, 'writeIssueCommand')
    await expect(commands.write(repo.id, 'command')).rejects.toThrow(
      'Remote filesystem unavailable'
    )
    expect(write).not.toHaveBeenCalled()
    expect(mocks.localCheck).not.toHaveBeenCalled()
    write.mockRestore()
  })
})

describe('local issue command', () => {
  it.each(['command', ' '])('writes and clears the local override: %j', async (content) => {
    const root = mkdtempSync(join(tmpdir(), 'quirky-runtime-ignore-'))
    const repo = {
      id: 'repo-1',
      path: root,
      displayName: 'local',
      badgeColor: '#000',
      addedAt: 0
    }
    mkdirSync(join(root, '.quirky'))
    writeFileSync(join(root, '.quirky', 'issue-command'), 'old command\n')
    const commands = new RuntimeRepositoryIssueCommand({ resolveRepo: async () => repo })
    try {
      await commands.write(repo.id, content)
      if (content.trim()) {
        expect(readFileSync(join(root, '.quirky', 'issue-command'), 'utf8')).toBe('command\n')
        expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('.quirky\n')
      } else {
        expect(existsSync(join(root, '.quirky', 'issue-command'))).toBe(false)
        expect(existsSync(join(root, '.gitignore'))).toBe(false)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
