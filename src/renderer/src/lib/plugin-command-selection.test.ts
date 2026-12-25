import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import {
  makeFolderWorkspace,
  makeWorktree,
  TEST_REPO
} from '@/store/slices/worktrees-slice-test-fixtures'
import type { PluginHostListEntry } from '../../../preload/api-types'
import { captureEditorFileOperationProvenance } from './editor-file-operation-owner'
import { trackEditorSelection } from './editor-line-selection'
import { pluginCommandSelection, relativeEditorLocation } from './plugin-command-selection'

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

describe('the lines an editorRange command receives', () => {
  const MAIN = 'repo1::/repo1'
  const FOLDER = 'folder:folder-1'
  const PROJECT = 'project:repo:repo1'
  const plugin: PluginHostListEntry = {
    pluginKey: 'lab.library',
    consentFingerprint: null,
    name: 'Library',
    version: '1.0.0',
    publisher: 'lab',
    status: 'running',
    hasWorker: true,
    restarts: 0,
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    projectScopes: [PROJECT, FOLDER],
    capabilities: [{ kind: 'editorLocation:read', description: '' }],
    panels: [],
    commands: []
  }
  const disposers: (() => void)[] = []

  function file(overrides: Partial<OpenFile> = {}): OpenFile {
    const worktreeId = overrides.worktreeId ?? MAIN
    return {
      id: 'app',
      filePath: '/repo1/src/app.ts',
      relativePath: 'src/app.ts',
      worktreeId,
      language: 'typescript',
      mode: 'edit',
      isDirty: false,
      operationProvenance: captureEditorFileOperationProvenance(
        useAppStore.getState(),
        worktreeId,
        undefined,
        false
      ),
      ...overrides
    }
  }

  function open(shown: OpenFile): void {
    useAppStore.setState({ openFiles: [shown], activeFileId: shown.id })
  }

  function select(
    fileId: string,
    [startLineNumber, startColumn, endLineNumber, endColumn]: [number, number, number, number]
  ) {
    let changed = () => {}
    let disposed = () => {}
    const range = { startLineNumber, startColumn, endLineNumber, endColumn }
    const instance = {
      getSelection: () => range,
      onDidChangeCursorSelection: (listener: () => void) => {
        changed = listener
        return { dispose: () => {} }
      },
      onDidDispose: (listener: () => void) => {
        disposed = listener
        return { dispose: () => {} }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Tracking calls only the three mocked editor methods above.
    trackEditorSelection(instance as unknown as Parameters<typeof trackEditorSelection>[0], {
      current: fileId
    })
    changed()
    disposers.push(() => disposed())
    return () => disposed()
  }

  const selected = (selection: 'editor' | 'editorRange' = 'editorRange') =>
    pluginCommandSelection(useAppStore.getState(), plugin, selection)

  const setHost = (hostId: 'local' | 'ssh:box') =>
    useAppStore.setState({
      worktreesByRepo: {
        repo1: [makeWorktree({ id: MAIN, repoId: 'repo1', path: '/repo1', hostId })]
      }
    })

  beforeEach(() => {
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      repos: [TEST_REPO],
      folderWorkspaces: [makeFolderWorkspace({ executionHostId: 'local' })],
      activeWorktreeId: MAIN,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null,
      activeTabType: 'editor',
      editorCursorLine: { app: 7 }
    })
    setHost('local')
  })
  afterEach(() => {
    disposers.splice(0).forEach((dispose) => dispose())
  })

  it('names the exact checkout and whole lines, and leaves other editor commands as they were', () => {
    open(file())
    select('app', [3, 5, 7, 1])
    expect(selected()).toEqual({
      projectKey: PROJECT,
      editor: {
        path: 'src/app.ts',
        line: 7,
        workspaceId: `worktree:${MAIN}`,
        unsaved: false,
        lines: { start: 3, end: 6 }
      }
    })
    expect(selected('editor')).toEqual({
      projectKey: PROJECT,
      editor: { path: 'src/app.ts', line: 7 }
    })
  })

  it('says when the buffer has unsaved edits', () => {
    open(file({ isDirty: true }))
    select('app', [3, 1, 4, 2])
    expect(selected()?.editor).toMatchObject({ unsaved: true, lines: { start: 3, end: 4 } })
  })

  it('keeps the selection of a file after another editor is used, until it closes', () => {
    open(file())
    const close = select('app', [2, 1, 2, 4])
    select('other', [9, 1, 12, 1])
    expect(selected()?.editor?.lines).toEqual({ start: 2, end: 2 })
    close()
    expect(selected()?.editor).not.toHaveProperty('lines')
  })

  it('sends no lines for a bare cursor', () => {
    open(file())
    select('app', [7, 4, 7, 4])
    expect(selected()?.editor).not.toHaveProperty('lines')
  })

  it('names a plain folder by its own key', () => {
    useAppStore.setState({ activeWorktreeId: FOLDER })
    open(file({ worktreeId: FOLDER, filePath: '/work/platform/plan.md', relativePath: 'plan.md' }))
    expect(selected()).toMatchObject({
      projectKey: FOLDER,
      editor: { path: 'plan.md', workspaceId: FOLDER }
    })
  })

  it('drops the file when its tab was opened on another host or in another workspace', () => {
    setHost('ssh:box')
    const stale = file()
    setHost('local')
    open(stale)
    select('app', [3, 1, 4, 2])
    expect(selected()).toEqual({ projectKey: PROJECT })
    open(file({ worktreeId: FOLDER }))
    expect(selected()).toEqual({ projectKey: PROJECT })
  })
})
