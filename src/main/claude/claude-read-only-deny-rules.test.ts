import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { claudeReadOutsideDenyRules } from './claude-read-only-deny-rules'

let root: string
let home: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-deny-rules-')))
  home = join(root, 'home')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

function folder(...names: string[]): string {
  const path = join(...names)
  mkdirSync(path, { recursive: true })
  return path
}

const rulesOf = async (workspace: string) =>
  new Set(await claudeReadOutsideDenyRules(workspace, [home]))
const folderRule = (path: string) => `Read(/${path}/**)`

it('leaves out every link that Claude would follow back to the workspace', async () => {
  const workspace = folder(home, 'Library', 'Dropbox', 'notes')
  const other = folder(home, 'Library', 'Dropbox', 'other')
  symlinkSync(join(home, 'Library', 'Dropbox'), join(home, 'Dropbox'))
  symlinkSync(workspace, join(home, 'current'))
  symlinkSync(folder(workspace, 'src'), join(home, 'src'))
  symlinkSync(home, join(home, 'home'))
  symlinkSync(other, join(home, 'other'))

  // The chat keeps the path the folder was opened with.
  for (const opened of [workspace, join(home, 'Dropbox', 'notes')]) {
    expect(await rulesOf(opened)).toEqual(
      new Set([folderRule(other), `Read(/${home}/other)`, folderRule(join(home, 'other'))])
    )
  }
})

it('leaves open the way to a workspace that is a link itself', async () => {
  const elsewhere = folder(root, 'volume', 'project')
  const beside = folder(home, 'stuff', 'beside')
  const workspace = join(home, 'stuff', 'project')
  symlinkSync(elsewhere, workspace)

  expect(await rulesOf(workspace)).toEqual(new Set([folderRule(beside)]))
})

it('uses a wildcard where Claude cannot match a name, but never over the workspace', async () => {
  const workspace = folder(home, 'a-b', 'trial')
  for (const name of ['back\\slash', 'trail ', 'a\\b', 'mid dle']) {
    folder(home, name)
  }

  expect(await rulesOf(workspace)).toEqual(
    new Set([
      folderRule(join(home, 'back?slash')),
      folderRule(join(home, 'trail?')),
      folderRule(`${home}/a\\\\b`),
      folderRule(join(home, 'mid dle'))
    ])
  )
})
