import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor'
import { indexEditorExternalWatchBatchPaths } from './editor-external-watch-path-index'

const repoScope = {
  worktreeId: 'wt-1',
  worktreePath: '/repo',
  runtimeEnvironmentId: null
}

function file(overrides: Partial<OpenFile> & Pick<OpenFile, 'id' | 'filePath'>): OpenFile {
  return {
    relativePath: 'file.ts',
    worktreeId: 'wt-1',
    mode: 'edit',
    isDirty: false,
    content: '',
    language: 'typescript',
    ...overrides
  } as OpenFile
}

describe('editor external watch path batch index', () => {
  it('routes POSIX literal-backslash updates only to the matching tab', () => {
    const scope = { worktreeId: 'wt-posix', worktreePath: '/repo', runtimeEnvironmentId: null }
    const literal = file({
      id: 'literal',
      worktreeId: scope.worktreeId,
      filePath: '/repo/a\\b.txt',
      relativePath: 'a\\b.txt'
    })
    const nested = file({
      id: 'nested',
      worktreeId: scope.worktreeId,
      filePath: '/repo/a/b.txt',
      relativePath: 'a/b.txt'
    })
    const index = indexEditorExternalWatchBatchPaths(
      {
        worktreePath: scope.worktreePath,
        events: [
          { kind: 'update', absolutePath: literal.filePath },
          { kind: 'update', absolutePath: nested.filePath }
        ]
      },
      [literal, nested],
      scope
    )
    expect(index.changes.map((change) => change.relativePath)).toEqual(['a\\b.txt', 'a/b.txt'])
    expect(index.matchingOpenFiles(index.changes[0])).toEqual([literal])
    expect(index.matchingOpenFiles(index.changes[1])).toEqual([nested])
  })

  it('filters owners and preserves open-file ordering across edit and diff matches', () => {
    const edit = file({ id: 'edit', filePath: '/repo/file.ts' })
    const runtime = file({
      id: 'runtime',
      filePath: '/repo/file.ts',
      runtimeEnvironmentId: 'env-1'
    })
    const diff = file({
      id: 'diff',
      filePath: '/repo/file.ts',
      mode: 'diff',
      diffSource: 'unstaged'
    })
    const index = indexEditorExternalWatchBatchPaths(
      {
        worktreePath: '/repo',
        events: [{ kind: 'update', absolutePath: '/repo/file.ts' }]
      },
      [diff, runtime, edit],
      repoScope
    )

    expect(index.matchingOpenFiles(index.changes[0]).map(({ id }) => id)).toEqual(['diff', 'edit'])
  })

  it('deduplicates repeated events and detects only working-tree combined diffs', () => {
    const index = indexEditorExternalWatchBatchPaths(
      {
        worktreePath: '/repo',
        events: [
          { kind: 'create', absolutePath: '/repo/file.ts' },
          { kind: 'update', absolutePath: '/repo/file.ts' },
          { kind: 'update', absolutePath: '/repo/folder', isDirectory: true }
        ]
      },
      [
        file({
          id: 'combined',
          filePath: '/repo',
          mode: 'diff',
          diffSource: 'combined-uncommitted'
        }),
        file({
          id: 'branch',
          filePath: '/repo',
          mode: 'diff',
          diffSource: 'combined-branch'
        })
      ],
      repoScope
    )

    expect(index.changes.map(({ relativePath }) => relativePath)).toEqual(['file.ts'])
    expect(index.createOrUpdatePaths.size).toBe(1)
    expect(index.hasCombinedDiffConsumer).toBe(true)
  })
})

const nfcRoot = '/repo'
// One name: precomposed as Git reports it (NFC), and decomposed jamo as APFS stores a Finder-made name (NFD).
const composedName = '노트.md'
const decomposedName = composedName.normalize('NFD')

function nfdFile(overrides: Partial<OpenFile> & Pick<OpenFile, 'id'>): OpenFile {
  return file({
    filePath: `${nfcRoot}/${composedName}`,
    relativePath: composedName,
    worktreeId: 'wt',
    language: 'markdown',
    isDirty: false,
    mode: 'edit',
    ...overrides
  })
}

function matchingIds(files: OpenFile[], changedName: string, worktreePath = nfcRoot): string[] {
  const absolutePath = `${worktreePath}/${changedName}`
  const index = indexEditorExternalWatchBatchPaths(
    { worktreePath, events: [{ kind: 'update', absolutePath }] },
    files,
    { worktreeId: 'wt', worktreePath, runtimeEnvironmentId: null }
  )
  return index.changes.flatMap((change) => index.matchingOpenFiles(change).map((file) => file.id))
}

describe('editor external watch path index across Unicode spellings', () => {
  it('matches clean composed tabs and diffs, but not dirty ones, to a decomposed watcher path', () => {
    const files = [
      nfdFile({ id: 'clean' }),
      nfdFile({ id: 'dirty', isDirty: true }),
      nfdFile({ id: 'diff', mode: 'diff', diffSource: 'unstaged' }),
      nfdFile({ id: 'dirty-diff', mode: 'diff', diffSource: 'unstaged', isDirty: true })
    ]
    expect(matchingIds(files, decomposedName)).toEqual(['clean', 'diff'])
  })

  it('matches a clean decomposed tab to a composed watcher path', () => {
    const files = [
      nfdFile({ id: 'clean', filePath: `${nfcRoot}/${decomposedName}` }),
      nfdFile({ id: 'dirty', filePath: `${nfcRoot}/${decomposedName}`, isDirty: true })
    ]
    expect(matchingIds(files, composedName)).toEqual(['clean'])
  })

  it('matches a clean composed tab when the worktree root itself is decomposed', () => {
    const decomposedRoot = `/${decomposedName}`
    const files = [
      nfdFile({ id: 'clean', filePath: `/${composedName}/a.md`, relativePath: 'a.md' })
    ]
    expect(matchingIds(files, 'a.md', decomposedRoot)).toEqual(['clean'])
  })
})
