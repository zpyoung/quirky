// @vitest-environment happy-dom
import { act, cleanup, fireEvent, renderHook, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { editor as MonacoEditor } from 'monaco-editor'
import type { DecoratedDiffComment } from './decorated-diff-comment'
import type * as ReactDomClientModule from 'react-dom/client'
import type * as DiffCommentZoneCardModule from './diff-comment-zone-card'
import type { NotesSendMenu } from '../editor/NotesSendMenu'

vi.mock('monaco-editor', () => import('monaco-editor/esm/vs/editor/editor.api.js'))

const notesMenuFixture = vi.hoisted(() => ({
  NotesSendMenu: vi.fn<typeof NotesSendMenu>(() => {
    throw new Error('Commentable-line lifecycle must not render the agent notes menu')
  })
}))

// Remote review-note lifecycle does not exercise saved-note delivery.
vi.mock('../editor/NotesSendMenu', () => ({ NotesSendMenu: notesMenuFixture.NotesSendMenu }))

const storeFixture = vi.hoisted(() => ({
  activeGroupIdByWorktree: {},
  clearDeliveredDiffComments: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: typeof storeFixture) => unknown) => selector(storeFixture)
}))

// Stub only the card render: this suite is about zone/root lifecycle, not card markup.
vi.mock('./diff-comment-zone-card', async (importOriginal) => ({
  ...(await importOriginal<typeof DiffCommentZoneCardModule>()),
  renderDiffCommentZoneCard: vi.fn()
}))

const rootCounts = vi.hoisted(() => ({ created: 0, unmounted: 0 }))

// Count only roots the decorator creates for its zones — @testing-library/react creates its own.
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactDomClientModule>()
  return {
    ...actual,
    createRoot: (container: Element, options?: Parameters<typeof actual.createRoot>[1]) => {
      const isZoneRoot = container.classList?.contains('quirky-diff-comment-inline') ?? false
      if (isZoneRoot) {
        rootCounts.created += 1
      }
      const root = actual.createRoot(container, options)
      return {
        render: (node: Parameters<typeof root.render>[0]) => root.render(node),
        unmount: () => {
          if (isZoneRoot) {
            rootCounts.unmounted += 1
          }
          root.unmount()
        }
      }
    }
  }
})

import { useDiffCommentDecorator } from './useDiffCommentDecorator'
import { DiffCommentDraftSlot } from './diff-comment-draft-slot'
import { DiffCommentOpenEdits } from './diff-comment-open-edits'
import { renderDiffCommentZoneCard } from './diff-comment-zone-card'
import {
  createFakeDiffCommentEditor,
  type FakeDiffCommentEditor
} from './diff-comment-editor-test-fixture'

const FILE_PATH = 'src/index.ts'
const REVIEW_SURFACE_ID = 'pr:acme/widgets:42'

function reviewNote(index: number): DecoratedDiffComment {
  return {
    id: `review-note-${index}`,
    worktreeId: REVIEW_SURFACE_ID,
    filePath: FILE_PATH,
    lineNumber: 10 + index,
    body: `Please rename this (${index}).`,
    createdAt: index,
    side: 'modified',
    author: 'octocat'
  }
}

// Every refresh of remote review data yields a fresh-but-equal array, exactly as the main process ships it.
function freshCommentableLines(): readonly number[] {
  return [10, 11, 12, 13, 14, 15, 16]
}

// Root teardown is deferred through queueMicrotask, so drain before asserting on unmount counts.
async function flushDeferredUnmounts(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

// Asserted as one object so a failure reports every lifecycle number at once.
function lifecycleTotals(fake: FakeDiffCommentEditor): Record<string, number> {
  return {
    createRootCalls: rootCounts.created,
    rootUnmounts: rootCounts.unmounted,
    monacoViewZones: fake.zones.size
  }
}

function isAddButtonVisible(domNode: HTMLElement): boolean {
  const button = domNode.querySelector<HTMLElement>('.quirky-diff-comment-add-btn')
  return button != null && button.style.display !== 'none'
}

type DecoratorProps = {
  commentableLineNumbers: readonly number[]
  comments: readonly DecoratedDiffComment[]
}

function renderDecorator(fake: FakeDiffCommentEditor, initialProps: DecoratorProps) {
  return renderHook(
    ({ commentableLineNumbers, comments }: DecoratorProps) =>
      useDiffCommentDecorator({
        editor: fake.editor,
        filePath: FILE_PATH,
        worktreeId: REVIEW_SURFACE_ID,
        comments,
        commentableLineNumbers,
        onAddCommentClick: vi.fn(),
        onDeleteComment: vi.fn()
      }),
    { initialProps }
  )
}

beforeEach(() => {
  rootCounts.created = 0
  rootCounts.unmounted = 0
})

afterEach(async () => {
  cleanup()
  await flushDeferredUnmounts()
  document.body.replaceChildren()
  try {
    expect(notesMenuFixture.NotesSendMenu).not.toHaveBeenCalled()
  } finally {
    vi.clearAllMocks()
  }
})

function countingCommentableLines(length: number): {
  lines: readonly number[]
  joins: () => number
} {
  const lines = Array.from({ length }, (_, index) => index + 1)
  let joins = 0
  Object.defineProperty(lines, 'join', {
    configurable: true,
    value: (separator?: string) => {
      joins += 1
      return Array.prototype.join.call(lines, separator)
    }
  })
  return { lines, joins: () => joins }
}

describe('useDiffCommentDecorator commentable-line churn', () => {
  it('joins the commentable-line array once, not once per render, for a stable array', () => {
    const fake = createFakeDiffCommentEditor()
    const comments = [reviewNote(1)]
    // reviewCommentLineNumbers carries every added and context line of the patch.
    const { lines, joins } = countingCommentableLines(4_000)
    const hook = renderDecorator(fake, { commentableLineNumbers: lines, comments })

    for (let render = 1; render < 100; render += 1) {
      hook.rerender({ commentableLineNumbers: lines, comments })
    }

    expect(joins()).toBe(1)
  })

  it('still re-keys on a fresh-but-equal array so the comment set survives a review refresh', () => {
    const fake = createFakeDiffCommentEditor()
    const comments = [reviewNote(1)]
    const hook = renderDecorator(fake, {
      commentableLineNumbers: freshCommentableLines(),
      comments
    })

    fake.emitMouseMove(12)
    expect(isAddButtonVisible(fake.domNode)).toBe(true)

    hook.rerender({ commentableLineNumbers: freshCommentableLines(), comments })

    fake.emitMouseMove(12)
    expect(isAddButtonVisible(fake.domNode)).toBe(true)
    expect(rootCounts.created).toBe(1)
  })

  it('keeps every comment root and view zone alive across value-equal review refreshes', async () => {
    const fake = createFakeDiffCommentEditor()
    const comments = [reviewNote(1), reviewNote(2), reviewNote(3)]
    const hook = renderDecorator(fake, {
      commentableLineNumbers: freshCommentableLines(),
      comments
    })

    expect(rootCounts.created).toBe(3)
    expect(fake.zones.size).toBe(3)

    for (let refresh = 0; refresh < 5; refresh += 1) {
      hook.rerender({ commentableLineNumbers: freshCommentableLines(), comments })
    }
    await flushDeferredUnmounts()

    expect(lifecycleTotals(fake)).toEqual({
      createRootCalls: 3,
      rootUnmounts: 0,
      monacoViewZones: 3
    })

    // Still tracked, so dropping a note reclaims its vertical space instead of leaving a blank gap.
    hook.rerender({ commentableLineNumbers: freshCommentableLines(), comments: comments.slice(1) })
    expect(fake.zones.size).toBe(2)
  })

  it('does not accumulate orphan zones when refreshes interleave with new review comments', async () => {
    const fake = createFakeDiffCommentEditor()
    let comments = [reviewNote(1)]
    const hook = renderDecorator(fake, {
      commentableLineNumbers: freshCommentableLines(),
      comments
    })

    for (let refresh = 2; refresh <= 6; refresh += 1) {
      comments = [...comments, reviewNote(refresh)]
      hook.rerender({ commentableLineNumbers: freshCommentableLines(), comments })
    }
    await flushDeferredUnmounts()

    // 6 live notes => 6 roots, 6 zones, nothing stranded.
    expect(lifecycleTotals(fake)).toEqual({
      createRootCalls: 6,
      rootUnmounts: 0,
      monacoViewZones: 6
    })
  })

  it('rebuilds the add-button overlay when the commentable lines really change', async () => {
    const fake = createFakeDiffCommentEditor()
    const comments = [reviewNote(1)]
    const hook = renderDecorator(fake, {
      commentableLineNumbers: [10, 11, 12] as readonly number[],
      comments
    })

    fake.emitMouseMove(40)
    expect(isAddButtonVisible(fake.domNode)).toBe(false)

    hook.rerender({ commentableLineNumbers: [10, 11, 12, 40], comments })
    await flushDeferredUnmounts()

    // Decorator is not stale: the widened set is live...
    fake.emitMouseMove(40)
    expect(isAddButtonVisible(fake.domNode)).toBe(true)
    // ...and the existing note's zone/root was neither orphaned nor rebuilt.
    expect(lifecycleTotals(fake)).toEqual({
      createRootCalls: 1,
      rootUnmounts: 0,
      monacoViewZones: 1
    })
  })

  it('removes its zones from Monaco when the model swaps under a retained editor', async () => {
    const fake = createFakeDiffCommentEditor()
    const comments = [reviewNote(1)]
    const hook = renderHook(
      ({ monacoModelIdentity }) =>
        useDiffCommentDecorator({
          editor: fake.editor,
          monacoModelIdentity,
          filePath: FILE_PATH,
          worktreeId: REVIEW_SURFACE_ID,
          comments,
          commentableLineNumbers: freshCommentableLines(),
          onAddCommentClick: vi.fn(),
          onDeleteComment: vi.fn()
        }),
      { initialProps: { monacoModelIdentity: 'modified-v1' } }
    )
    const firstZoneIds = [...fake.zones.keys()]

    hook.rerender({ monacoModelIdentity: 'modified-v2' })
    await flushDeferredUnmounts()

    // Stale zone ids are gone rather than left as untracked blank gaps, and the note was rebuilt.
    expect(fake.zones.size).toBe(1)
    expect([...fake.zones.keys()]).not.toEqual(firstZoneIds)
    expect(rootCounts.created).toBe(2)
    expect(rootCounts.unmounted).toBe(1)
  })
})

/** No zones exist in the overlay disposal case, so the hook never reaches these. */
const viewZoneAccessor: MonacoEditor.IViewZoneChangeAccessor = {
  addZone: () => '',
  removeZone: () => undefined,
  layoutZone: () => undefined
}

describe('useDiffCommentDecorator model lifecycle', () => {
  it('rebuilds model-scoped resources when a retained editor swaps models', () => {
    const editorDomNode = document.createElement('div')
    document.body.appendChild(editorDomNode)
    const disposeMouseMove = vi.fn()
    const disposeMouseLeave = vi.fn()
    const disposeScroll = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial stand-in for Monaco's ICodeEditor; useDiffCommentDecorator calls only the members defined here, and a real editor needs a laid-out DOM this suite does not build.
    const editor = {
      getDomNode: () => editorDomNode,
      getContainerDomNode: () => editorDomNode,
      getOption: () => 19,
      createDecorationsCollection: () => ({ set: () => {}, clear: () => {} }),
      onMouseMove: () => ({ dispose: disposeMouseMove }),
      onMouseLeave: () => ({ dispose: disposeMouseLeave }),
      onDidScrollChange: () => ({ dispose: disposeScroll }),
      onDidDispose: () => ({ dispose: () => {} }),
      changeViewZones: (callback: (accessor: MonacoEditor.IViewZoneChangeAccessor) => void) =>
        callback(viewZoneAccessor)
    } as unknown as MonacoEditor.ICodeEditor
    const hook = renderHook(
      ({ monacoModelIdentity }) =>
        useDiffCommentDecorator({
          editor,
          monacoModelIdentity,
          filePath: 'notes.ts',
          worktreeId: 'worktree-1',
          comments: [],
          onAddCommentClick: vi.fn(),
          onDeleteComment: vi.fn()
        }),
      { initialProps: { monacoModelIdentity: 'modified-v1' } }
    )
    const firstButton = editorDomNode.querySelector('.quirky-diff-comment-add-btn')
    expect(firstButton).not.toBeNull()

    hook.rerender({ monacoModelIdentity: 'modified-v2' })

    const replacementButton = editorDomNode.querySelector('.quirky-diff-comment-add-btn')
    expect(replacementButton).not.toBeNull()
    expect(replacementButton).not.toBe(firstButton)
    expect(disposeMouseMove).toHaveBeenCalledOnce()
    expect(disposeMouseLeave).toHaveBeenCalledOnce()
    expect(disposeScroll).toHaveBeenCalledOnce()
  })
})

describe('useDiffCommentDecorator open note edits', () => {
  const EDITED_BODY = 'Please rename this to match the module.'

  beforeEach(async () => {
    const actual = await vi.importActual<typeof DiffCommentZoneCardModule>(
      './diff-comment-zone-card'
    )
    vi.mocked(renderDiffCommentZoneCard).mockImplementation(actual.renderDiffCommentZoneCard)
  })

  afterEach(() => {
    vi.mocked(renderDiffCommentZoneCard).mockReset()
  })

  function renderEditableNote(
    fake: FakeDiffCommentEditor,
    onUpdateComment: (commentId: string, body: string) => Promise<boolean>,
    openEdits?: DiffCommentOpenEdits,
    draftSlot?: DiffCommentDraftSlot
  ) {
    const comments = [reviewNote(1)]
    return renderHook(
      ({ monacoModelIdentity }) =>
        useDiffCommentDecorator({
          editor: fake.editor,
          monacoModelIdentity,
          filePath: FILE_PATH,
          worktreeId: REVIEW_SURFACE_ID,
          comments,
          onDeleteComment: vi.fn(),
          onUpdateComment,
          openEdits,
          onCreateComment: vi.fn().mockResolvedValue(true),
          draftSlot
        }),
      { initialProps: { monacoModelIdentity: 'modified-v1' } }
    )
  }

  // The note's current card, attached the way Monaco would mount its zone.
  function noteCard(fake: FakeDiffCommentEditor) {
    const zones = [...fake.zones.values()]
    expect(zones).toHaveLength(1)
    fake.domNode.replaceChildren(zones[0].domNode)
    return within(zones[0].domNode)
  }

  function typeEdit(fake: FakeDiffCommentEditor): void {
    fireEvent.click(noteCard(fake).getByRole('button', { name: 'Edit note' }))
    fireEvent.change(noteCard(fake).getByRole('textbox'), { target: { value: EDITED_BODY } })
  }

  it('keeps the typed text when the diffed file changes', async () => {
    const fake = createFakeDiffCommentEditor()
    const hook = renderEditableNote(fake, vi.fn().mockResolvedValue(true))
    typeEdit(fake)

    hook.rerender({ monacoModelIdentity: 'modified-v2' })
    await act(flushDeferredUnmounts)

    expect(noteCard(fake).getByRole('textbox')).toHaveProperty('value', EDITED_BODY)

    fireEvent.click(noteCard(fake).getByRole('button', { name: 'Cancel' }))
    hook.rerender({ monacoModelIdentity: 'modified-v3' })
    await act(flushDeferredUnmounts)

    expect(noteCard(fake).queryByRole('textbox')).toBeNull()
  })

  it('keeps the typed text when the whole diff row remounts', async () => {
    const openEdits = new DiffCommentOpenEdits()
    const first = createFakeDiffCommentEditor()
    const row = renderEditableNote(first, vi.fn().mockResolvedValue(true), openEdits)
    typeEdit(first)
    row.unmount()
    await act(flushDeferredUnmounts)

    const second = createFakeDiffCommentEditor()
    renderEditableNote(second, vi.fn().mockResolvedValue(true), openEdits)

    expect(noteCard(second).getByRole('textbox')).toHaveProperty('value', EDITED_BODY)
  })

  it('brings the text back only once a save that outlived its card has failed', async () => {
    let settleSave: (saved: boolean) => void = () => {}
    const onUpdateComment = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          settleSave = resolve
        })
    )
    const fake = createFakeDiffCommentEditor()
    const hook = renderEditableNote(fake, onUpdateComment)
    typeEdit(fake)
    fireEvent.click(noteCard(fake).getByRole('button', { name: 'Save' }))

    hook.rerender({ monacoModelIdentity: 'modified-v2' })
    await act(flushDeferredUnmounts)
    expect(noteCard(fake).queryByRole('textbox')).toBeNull()

    await act(async () => settleSave(false))

    expect(noteCard(fake).getByRole('textbox')).toHaveProperty('value', EDITED_BODY)
  })

  // Lets scheduled card work run, attaching each zone the way Monaco would.
  async function settleCards(fake: FakeDiffCommentEditor): Promise<void> {
    for (let frame = 0; frame < 3; frame += 1) {
      const zones = [...fake.zones.values()]
      act(() => {
        for (const { domNode, onDomNodeTop } of zones) {
          if (!domNode.isConnected) {
            fake.domNode.append(domNode)
            onDomNodeTop?.(0)
          }
        }
      })
      await act(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve(undefined)))
      )
    }
  }

  it.each([
    { typedInLast: 'the edited note', focusedBody: EDITED_BODY },
    { typedInLast: 'the new note', focusedBody: 'Half-typed new note' }
  ])(
    'restores an edit and a new note from one row, and focuses $typedInLast typed in last',
    async ({ focusedBody }) => {
      const openEdits = new DiffCommentOpenEdits()
      const draftSlot = new DiffCommentDraftSlot()
      draftSlot.pending = { draft: { lineNumber: 20 }, body: 'Half-typed new note' }
      const save = vi.fn().mockResolvedValue(true)
      const first = createFakeDiffCommentEditor()
      const row = renderEditableNote(first, save, openEdits, draftSlot)
      typeEdit(first)
      await settleCards(first)
      act(() => within(first.domNode).getByDisplayValue(focusedBody).focus())
      row.unmount()
      await act(flushDeferredUnmounts)
      expect(document.activeElement).toBe(document.body)

      const second = createFakeDiffCommentEditor()
      renderEditableNote(second, save, openEdits, draftSlot)
      await settleCards(second)

      const restored = within(second.domNode)
      expect(restored.getByDisplayValue(EDITED_BODY)).toBeInstanceOf(HTMLTextAreaElement)
      expect(restored.getByDisplayValue('Half-typed new note')).toBeInstanceOf(HTMLTextAreaElement)
      expect(document.activeElement).toBe(restored.getByDisplayValue(focusedBody))
    }
  )
})
