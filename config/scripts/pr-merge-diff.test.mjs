import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { readPrDiff } from './pr-merge-diff.mjs'

it('retains both rename directions, earlier commits, removed tokens and both generations of imports', () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-merge-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const put = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  const commit = () => {
    git('add', '-f', '.')
    git('-c', 'user.name=CI', '-c', 'user.email=ci@example.org', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q')
  put('.github/workflows/out.yml', 'name: out\n')
  put('in.yml', 'name: in\n')
  put('src/view.ts', "import './old'\nt('removed')\n")
  put('src/old.ts', '')
  put('.agents/skills/docs/SKILL.md', 'ok')
  const base = commit()
  git('mv', '.github/workflows/out.yml', 'out.yml')
  git('mv', 'in.yml', '.github/workflows/in.yml')
  put('src/view.ts', "import './new.js'\n")
  put('src/new.ts', '')
  mkdirSync(join(root, '.claude/skills'), { recursive: true })
  symlinkSync('../../.agents/skills/docs', join(root, '.claude/skills/docs'))
  commit()
  put('some dir/new\nname.md', 'last push')
  const source = commit()
  const change = readPrDiff(base, source, root)
  expect(change.files).toEqual(
    expect.arrayContaining([
      '.github/workflows/in.yml',
      '.github/workflows/out.yml',
      'in.yml',
      'out.yml',
      'some dir/new\nname.md'
    ])
  )
  expect(change.lines.get('src/view.ts')).toContain("t('removed')")
  expect(change.imports(['src/view.ts'])).toEqual(new Set(['src/old.ts', 'src/new.ts']))
  expect(change.links).toEqual(['.claude/skills/docs'])
  symlinkSync('../../.agents/skills/docs', join(root, '.claude/skills/different'))
  expect(() => readPrDiff(base, commit(), root)).toThrow(/link/)
  expect(() => readPrDiff(source, source, root)).toThrow(/diff/)
})
