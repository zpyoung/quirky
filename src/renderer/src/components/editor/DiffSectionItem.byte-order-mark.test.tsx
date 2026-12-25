// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { act, cleanup, render } from '@testing-library/react'
import { useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import {
  useCombinedDiffSectionActions,
  type CombinedDiffSectionActions
} from './combined-diff/review-controls/use-combined-diff-section-actions'
import type { DiffSection } from './diff-section-types'
import { DiffSectionItem } from './DiffSectionItem'
import { stubMonacoBrowserApis } from './monaco-browser-api-stubs.test-fixture'

const writeFile = vi.fn()
const ON_DISK = '\uFEFFname,city\n'

const file: OpenFile = {
  id: 'combined',
  filePath: '/repo',
  relativePath: '',
  // Always local, so the save needs no host catalog.
  worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
  language: 'plaintext',
  isDirty: false,
  mode: 'diff'
}

const loaded: DiffSection = {
  key: 'people.txt',
  path: 'people.txt',
  status: 'modified',
  area: 'unstaged',
  originalContent: '\uFEFFname\n',
  modifiedContent: ON_DISK,
  collapsed: false,
  loading: false,
  dirty: false,
  diffResult: {
    kind: 'text',
    originalContent: '\uFEFFname\n',
    modifiedContent: ON_DISK,
    originalIsBinary: false,
    modifiedIsBinary: false
  },
  largeDiffRenderLimit: null
}

const noop = (): void => {}

function CombinedSection({
  actionsRef
}: {
  actionsRef: { current: CombinedDiffSectionActions | null }
}): React.JSX.Element {
  const [sections, setSections] = useState([loaded])
  const sectionsRef = useRef(sections)
  const actions = useCombinedDiffSectionActions({
    activeGroupId: undefined,
    branchCompare: null,
    canOpenWorkspaceFileBrowserForPath: () => false,
    commitCompare: null,
    file,
    isAllMode: false,
    isBranchMode: false,
    isCommitMode: false,
    sections,
    sectionsRef,
    setSectionHeights: noop,
    setSections
  })
  useLayoutEffect(() => {
    sectionsRef.current = sections
    actionsRef.current = actions
  })
  return (
    <DiffSectionItem
      section={sections[0]}
      index={0}
      isBranchMode={false}
      sideBySide
      isDark={false}
      sectionHeight={undefined}
      loadSection={noop}
      retrySection={noop}
      toggleSection={noop}
      openSection={noop}
      openSectionTitle="Open file"
      setSectionHeights={noop}
      setSections={setSections}
      modifiedEditorsRef={actions.modifiedEditorsRef}
      handleSectionSaveRef={actions.handleSectionSaveRef}
    />
  )
}

beforeEach(() => {
  stubMonacoBrowserApis()
  writeFile.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('api', { fs: { writeFile } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const model of monaco.editor.getModels()) {
    model.dispose()
  }
})

it('saves a section edit with the BOM of the file, without editing the model again', async () => {
  const actionsRef: { current: CombinedDiffSectionActions | null } = { current: null }
  render(<CombinedSection actionsRef={actionsRef} />)
  // DiffSectionItem registers its editable pane at the end of onMount.
  const model = await vi.waitFor(() => {
    const mounted = actionsRef.current?.modifiedEditorsRef.current.get(0)?.getModel()
    expect(mounted).toBeTruthy()
    return mounted!
  })
  const onModelChange = vi.fn()
  model.onDidChangeContent(onModelChange)

  act(() => {
    model.pushEditOperations(
      [],
      [{ range: model.getFullModelRange(), text: 'name,city\nAda,London\n' }],
      () => null
    )
  })
  expect(onModelChange).toHaveBeenCalledTimes(1)

  await act(() => actionsRef.current!.handleSectionSaveRef.current(0))
  expect(writeFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      filePath: '/repo/people.txt',
      content: '\uFEFFname,city\nAda,London\n',
      diskPrecondition: {
        expectedSignature: getDiskBaselineSignature(ON_DISK),
        allowMissing: false,
        requireLosslessUtf8: true
      }
    })
  )
})
