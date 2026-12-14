import { expect, it } from 'vitest'
import { relativeEditorLocation } from './plugin-command-selection'

it('only exposes relative editor references inside the selected worktree', () => {
  expect(relativeEditorLocation('/notes/', '/notes/src/page.md', 'src/page.md', 12)).toEqual({
    path: 'src/page.md',
    line: 12
  })
  expect(relativeEditorLocation('/notes', '/notes/readme', 'readme', 0)).toEqual({ path: 'readme' })
  expect(relativeEditorLocation('/notes', '/other/readme', 'readme')).toBeUndefined()
  for (const path of [
    '',
    '/outside',
    '../secret',
    'sub/../../secret',
    './draft',
    'folder//link',
    'docs:42',
    'folder\\\\file',
    'private\nfile'
  ]) {
    expect(relativeEditorLocation('/notes', `/notes/${path}`, path)).toBeUndefined()
  }
})
