// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { readyBehavior } from '@/components/behavior-review/behavior-review.test-fixture'
import { attachClosedEditorTabCleanup } from '@/components/editor/closed-editor-tab-controller'
import {
  fakeHost,
  journalRow
} from '@/components/native-chat/use-structured-agent-session-fake-host.test-support'
import { resetStructuredAgentSessionReadOwnersForTests } from '@/components/native-chat/structured-agent-session-read-owner'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import {
  AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import type { AgentJournalTurnChangesItem } from '../../../../../shared/agent-session-journal-v1-items'
import type {
  FileOutcomeReason,
  TurnChangesReview,
  TurnChangesViewOnlyReason
} from '../../../../../shared/turn-changes-review'
import { parseUnifiedPatchHunks } from '../../../../../shared/unified-patch-hunks'
import { TurnChangesTab } from './TurnChangesTab'
import { dropTurnChangesTab, useTurnChangesTabStore } from './turn-changes-tab-store'

const mocks = vi.hoisted(() => ({ readItem: vi.fn(), backToChat: vi.fn() }))

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake =
    await import('@/components/native-chat/use-structured-agent-session-fake-host.test-support')
  return {
    ...actual,
    ...fake.fakeStructuredSessionClient(),
    supportsStructuredAgentSessionItemDetail: async () => true,
    readStructuredAgentSessionItem: mocks.readItem
  }
})

vi.mock('@/lib/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: mocks.backToChat
}))

const LOCK = 'pnpm-lock.yaml'
const SOURCE = 'src/retry.ts'
const CREATED = 'scripts/tmp-check.mjs'

const PATCHES: Record<string, string> = {
  [LOCK]:
    '@@ -40,1 +40,1 @@\n-  specifier: ^4.1.0\n+  specifier: ^4.2.0\n@@ -212,1 +212,1 @@\n-retry@4.1.0:\n+retry@4.2.0:\n',
  [SOURCE]: '@@ -12,1 +12,1 @@\n-const delay = 400\n+const delay = 200\n',
  [CREATED]: '@@ -0,0 +1,1 @@\n+console.log(1)\n'
}

const hunkIds = (path: string): string[] =>
  parseUnifiedPatchHunks(path, PATCHES[path] ?? '').map((hunk) => hunk.id)

const FILES: AgentJournalTurnChangesItem['files'] = [
  { path: LOCK, status: 'modified', added: 2, removed: 2 },
  { path: SOURCE, status: 'modified', added: 1, removed: 1 },
  { path: CREATED, status: 'added', added: 1, removed: 0 }
]

function changes(
  review: Partial<TurnChangesReview> | null = {},
  files: AgentJournalTurnChangesItem['files'] = FILES
): AgentJournalTurnChangesItem {
  return {
    kind: 'turn-changes',
    turnId: 'turn-1',
    source: 'git-tree',
    fromTree: 'from',
    toTree: 'to',
    files,
    ...(review === null
      ? {}
      : { review: { commandRan: true, otherWriters: [], reverted: [], ...review } })
  }
}

type Answer = (method: string, params: Record<string, unknown>) => unknown

function show(
  options: {
    body?: AgentJournalTurnChangesItem | null
    revert?: Answer
    diff?: Answer
    behavior?: Answer
    capabilities?: string[]
  } = {}
): ReturnType<typeof render> {
  const body = options.body === undefined ? changes() : options.body
  fakeHost.start({
    items: body ? [journalRow('changes', 2, body)] : [],
    capabilities: options.capabilities ?? [AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY],
    answer: (method, params) => {
      if (method === 'agentSession.turnDiff') {
        return (
          options.diff?.(method, params) ?? {
            ok: true,
            patch: PATCHES[String(params.path)] ?? '',
            truncated: false
          }
        )
      }
      if (method === 'agentSession.turnBehavior') {
        return options.behavior?.(method, params)
      }
      if (method === 'agentSession.turnRevert') {
        return options.revert?.(method, params) ?? { ok: true, files: [] }
      }
      return undefined
    }
  })
  return render(
    <TurnChangesTab
      tabId="tab-1"
      title="Changed during this turn"
      worktreeId="wt-1"
      source={{ target: { kind: 'local' }, sessionId: 'session-1', turnId: 'turn-1' }}
    />
  )
}

const onScreen = { only: null as string[] | null }

class FakeIntersectionObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(element: Element): void {
    if (!onScreen.only || onScreen.only.includes(element.getAttribute('aria-label') ?? '')) {
      this.callback(
        // SAFETY: the hook reads only isIntersecting.
        [{ isIntersecting: true, target: element } as IntersectionObserverEntry],
        // SAFETY: the hook never reads the observer argument.
        this as unknown as IntersectionObserver
      )
    }
  }
  disconnect(): void {}
  unobserve(): void {}
}

const box = (lines: string, path: string): Promise<HTMLElement> =>
  screen.findByRole('checkbox', { name: `Revert ${lines} in ${path}` })

const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })

async function selectAll(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Select all 3 changes' }))
  await screen.findByRole('button', { name: 'Revert selected (3)' })
}

beforeEach(() => {
  onScreen.only = null
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  useTurnChangesTabStore.setState({ views: {} })
  mocks.readItem.mockReset().mockResolvedValue(null)
  mocks.backToChat.mockReset()
})

afterEach(() => {
  cleanup()
  resetStructuredAgentSessionReadOwnersForTests()
  vi.unstubAllGlobals()
})

describe('selecting changes', () => {
  it('starts with nothing selected and counts what is picked', async () => {
    show()
    const first = await box('line 40', LOCK)

    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
    for (const each of screen.getAllByRole('checkbox')) {
      expect(each).not.toBeChecked()
    }
    expect(button('Revert selected')).toBeDisabled()
    expect(screen.getByText(/Nothing is selected\. A command ran/)).toBeInTheDocument()

    fireEvent.click(first)

    expect(first).toBeChecked()
    expect(button('Revert selected (1)')).toBeEnabled()
  })

  it('selects every change but no created file, and clears them again', async () => {
    const revert = vi.fn((): unknown => ({ ok: true, files: [] }))
    show({ revert })
    await selectAll()

    fireEvent.click(button('Clear selection'))
    expect(button('Revert selected')).toBeDisabled()

    await selectAll()
    fireEvent.click(button('Revert selected (3)'))

    await waitFor(() => expect(revert).toHaveBeenCalled())
    expect(fakeHost.calls('agentSession.turnRevert')[0]).toMatchObject({
      turnId: 'turn-1',
      targets: [
        { kind: 'hunks', path: LOCK, hunkIds: hunkIds(LOCK) },
        { kind: 'hunks', path: SOURCE, hunkIds: hunkIds(SOURCE) }
      ]
    })
    expect(JSON.stringify(fakeHost.calls('agentSession.turnRevert')[0])).not.toContain(CREATED)
  })

  it('reads files off screen only when Select all needs them, and says it is loading', async () => {
    onScreen.only = [LOCK]
    let finish: (value: unknown) => void = () => {}
    show({
      diff: (_method, params) =>
        params.path === SOURCE ? new Promise((resolve) => (finish = resolve)) : undefined
    })
    await box('line 40', LOCK)
    expect(fakeHost.calls('agentSession.turnDiff').map((call) => call.path)).toEqual([LOCK])

    fireEvent.click(button('Select all changes'))

    expect(button('Loading all changes')).toBeDisabled()
    finish({ ok: true, patch: PATCHES[SOURCE], truncated: false })
    expect(await screen.findByRole('button', { name: 'Revert selected (3)' })).toBeEnabled()
    expect(await box('line 12', SOURCE)).toBeChecked()
  })

  it('drops a picked change that is reverted elsewhere while the tab is open', async () => {
    show()
    await selectAll()
    const [reverted = ''] = hunkIds(SOURCE)

    act(() => {
      fakeHost.batch([journalRow('changes', 3, changes({ reverted: [reverted] }), { revision: 2 })])
    })

    expect(await screen.findByText('Line 12, reverted')).toBeInTheDocument()
    fireEvent.click(button('Revert selected (2)'))
    await waitFor(() => expect(fakeHost.calls('agentSession.turnRevert')).toHaveLength(1))
    expect(fakeHost.calls('agentSession.turnRevert')[0]?.targets).toEqual([
      { kind: 'hunks', path: LOCK, hunkIds: hunkIds(LOCK) }
    ])
  })

  it('takes a file that Undo put back as reverted, though only its path is recorded', async () => {
    show()
    await selectAll()

    act(() => {
      fakeHost.batch([journalRow('changes', 3, changes({ reverted: [LOCK] }), { revision: 2 })])
    })

    expect(await screen.findByText('Line 40, reverted')).toBeInTheDocument()
    expect(screen.getByText('Line 212, reverted')).toBeInTheDocument()
    expect(screen.getByText('2 of 4 changes reverted')).toBeInTheDocument()
    fireEvent.click(button('Revert selected (1)'))
    await waitFor(() => expect(fakeHost.calls('agentSession.turnRevert')).toHaveLength(1))
    expect(fakeHost.calls('agentSession.turnRevert')[0]?.targets).toEqual([
      { kind: 'hunks', path: SOURCE, hunkIds: hunkIds(SOURCE) }
    ])
  })

  it('offers no checkbox for a binary file, a cut-short change or a reverted one', async () => {
    const [reverted = ''] = hunkIds(SOURCE)
    show({
      body: changes({ reverted: [reverted] }, [
        { path: 'logo.png', status: 'modified' },
        { path: 'big.txt', status: 'modified' },
        { path: SOURCE, status: 'modified' }
      ]),
      diff: (_method, params) => {
        if (params.path === 'logo.png') {
          return { ok: true, patch: 'Binary files a/logo.png and b/logo.png differ\n' }
        }
        return params.path === 'big.txt'
          ? { ok: true, patch: '@@ -1,2 +1,2 @@\n-a\n+b', truncated: true }
          : undefined
      }
    })

    expect(await screen.findByText(/Binary file/)).toBeInTheDocument()
    expect(await screen.findByText(/cut short at the host's size limit, so/)).toBeInTheDocument()
    expect(await screen.findByText('Line 12, reverted')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})

describe('file names that are also object members', () => {
  it('selects, reads, reverts and reports them like any other file', async () => {
    const paths = ['constructor', '__proto__', 'toString']
    show({
      body: changes(
        {},
        paths.map((path) => ({ path, status: 'modified' as const }))
      ),
      diff: () => ({ ok: true, patch: PATCHES[SOURCE], truncated: false }),
      revert: () => ({
        ok: true,
        files: [
          { path: 'constructor', state: 'reverted' },
          { path: '__proto__', state: 'left-alone', reason: 'overlap', current: 'const now = 1\n' },
          { path: 'toString', state: 'reverted' }
        ]
      })
    })
    for (const path of paths) {
      fireEvent.click(await box('line 12', path))
    }
    fireEvent.click(button('Clear selection'))
    await selectAll()
    fireEvent.click(button('Revert selected (3)'))

    expect(await screen.findByText('2 of 3 changes reverted.')).toBeInTheDocument()
    expect(fakeHost.calls('agentSession.turnRevert')[0]?.targets).toEqual(
      paths.map((path) => expect.objectContaining({ kind: 'hunks', path }))
    )
    const compare = screen.getByRole('group', { name: 'Versions of __proto__' })
    expect(within(compare).getByText('const now = 1')).toBeInTheDocument()
    expect(await box('line 12', '__proto__')).toBeChecked()
    expect(screen.getAllByText('Line 12, reverted')).toHaveLength(2)
  })
})

describe('created, deleted and renamed files', () => {
  it('deletes a created file only through its own button', async () => {
    const revert = vi.fn(() => ({ ok: true, files: [{ path: CREATED, state: 'reverted' }] }))
    show({ revert })

    expect(await screen.findByText(/Select all never includes it/)).toBeInTheDocument()
    fireEvent.click(button(`Delete this file: ${CREATED}`))

    expect(await screen.findByText(`${CREATED}: deleted.`)).toBeInTheDocument()
    expect(fakeHost.calls('agentSession.turnRevert')[0]?.targets).toEqual([
      { kind: 'delete-created', path: CREATED }
    ])
    expect(screen.queryByRole('button', { name: `Delete this file: ${CREATED}` })).toBeNull()
  })

  it('restores a deleted and a renamed file whole', async () => {
    show({
      body: changes({}, [
        { path: 'gone.ts', status: 'deleted' },
        { path: 'new.ts', oldPath: 'old.ts', status: 'renamed' }
      ])
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Restore this file: gone.ts' }))
    await waitFor(() => expect(button('Restore this file: new.ts')).toBeEnabled())
    fireEvent.click(button('Restore this file: new.ts'))

    await waitFor(() => expect(fakeHost.calls('agentSession.turnRevert')).toHaveLength(2))
    expect(fakeHost.calls('agentSession.turnRevert').map((call) => call.targets)).toEqual([
      [{ kind: 'restore-path', path: 'gone.ts' }],
      [{ kind: 'restore-path', path: 'new.ts' }]
    ])
    expect(screen.getByText('old.ts → new.ts')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})

describe('after a revert', () => {
  const reasons: [FileOutcomeReason | undefined, RegExp][] = [
    ['overlap', /lines changed again since this turn/],
    ['unsaved-overlap', /unsaved edits on the same or neighboring lines/],
    ['window-silent', /didn't answer/],
    ['combined-diff-unsaved', /unsaved edits in View all changes.*Open it to save or discard them/],
    ['changed-since', /kept changing/],
    ['path-taken', /already at the old path/],
    ['unsupported', /binary files, links, submodules or files over 5 MB/],
    [undefined, /left as it is/]
  ]

  it.each(reasons)('says why a file was left alone: %s', async (reason, words) => {
    show({
      revert: () => ({
        ok: true,
        files: [
          { path: LOCK, state: 'reverted' },
          { path: SOURCE, state: 'left-alone', ...(reason ? { reason } : {}) }
        ]
      })
    })
    await selectAll()
    fireEvent.click(button('Revert selected (3)'))

    const announced = await screen.findByText('2 of 3 changes reverted.')
    const live = announced.closest('[aria-live="polite"]')
    expect(live).toHaveTextContent(SOURCE)
    expect(live).toHaveTextContent(words)
    expect(await box('line 12', SOURCE)).toBeChecked()
    expect(screen.getByText('Line 40, reverted')).toBeInTheDocument()
    expect(button('Revert selected (1)')).toBeEnabled()
  })

  it('shows the version in the file now beside an overlap', async () => {
    show({
      revert: () => ({
        ok: true,
        files: [
          { path: SOURCE, state: 'left-alone', reason: 'overlap', current: 'const delay = 300\n' }
        ]
      })
    })
    fireEvent.click(await box('line 12', SOURCE))
    fireEvent.click(button('Revert selected (1)'))

    const compare = await screen.findByRole('group', { name: `Versions of ${SOURCE}` })
    expect(within(compare).getByText('Before this turn')).toBeInTheDocument()
    expect(within(compare).getByText('const delay = 400')).toBeInTheDocument()
    expect(within(compare).getByText('After this turn')).toBeInTheDocument()
    expect(within(compare).getByText('In the file now')).toBeInTheDocument()
    expect(within(compare).getByText('const delay = 300')).toBeInTheDocument()
  })

  it('says when every change is reverted', async () => {
    show({
      body: changes({}, FILES.slice(0, 2)),
      revert: () => ({
        ok: true,
        files: [
          { path: LOCK, state: 'reverted' },
          { path: SOURCE, state: 'reverted' }
        ]
      })
    })
    await selectAll()
    fireEvent.click(button('Revert selected (3)'))

    expect(
      await screen.findByText(
        'All 3 changes were reverted. Pi will be told with your next message.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  const refusals: [Record<string, unknown>, RegExp][] = [
    [{ ok: false, reason: 'gone' }, /Nothing was reverted\. These changes are no longer available/],
    [{ ok: false, reason: 'view-only' }, /Nothing was reverted\. This turn can only be viewed/],
    [{ ok: false, reason: 'busy' }, /Nothing was reverted\. Pi is still working/],
    [{ ok: false, reason: 'write-failed' }, /Nothing was reverted\. A file couldn't be written/],
    [
      { ok: false, reason: 'write-failed', differs: ['a.ts', 'b.ts'] },
      /couldn't put back everything\. Check these files: a\.ts, b\.ts/
    ],
    [{ ok: false, refusal: { code: 'x', message: 'y' } }, /Couldn't revert/],
    [{ ok: false, reason: 'quota' }, /doesn't know\. Check the files before you try again/],
    [{ ok: false, reason: 'quota', differs: ['a.ts'] }, /doesn't know\. Check these files: a\.ts/]
  ]

  it.each(refusals)('explains a refusal and keeps the selection: %o', async (reply, words) => {
    show({ revert: () => reply })
    await selectAll()
    fireEvent.click(button('Revert selected (3)'))

    expect(await screen.findByText(words)).toBeInTheDocument()
    expect(button('Revert selected (3)')).toBeEnabled()
  })

  it('does not claim nothing changed when the host never answered', async () => {
    show({ revert: () => Promise.reject(new Error('timed out')) })
    await selectAll()
    fireEvent.click(button('Revert selected (3)'))

    expect(await screen.findByText(/didn't hear back.*Check the files/)).toBeInTheDocument()
    expect(button('Revert selected (3)')).toBeEnabled()
  })

  it('takes one revert at a time', async () => {
    show({ revert: () => new Promise(() => {}) })
    await selectAll()
    const revert = button('Revert selected (3)')
    fireEvent.click(revert)
    fireEvent.click(revert)

    expect(button('Reverting…')).toBeDisabled()
    expect(button(`Delete this file: ${CREATED}`)).toBeDisabled()
    expect(fakeHost.calls('agentSession.turnRevert')).toHaveLength(1)
  })
})

describe('view only', () => {
  const reasons: [TurnChangesViewOnlyReason, RegExp][] = [
    ['snapshot-late', /wasn't ready before Pi started/],
    ['agent-started', /Pi started this turn by itself/],
    ['not-git', /isn't a Git repository.*can't list what it changed/],
    ['snapshot-failed', /couldn't take a snapshot/]
  ]

  it.each(reasons)('says why a %s turn can only be viewed', async (viewOnly, words) => {
    show({ body: changes({ viewOnly }) })

    expect(await screen.findByText(words)).toBeInTheDocument()
    expect(await screen.findByText('const delay = 200')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /Revert|Select all|Delete/ })).toBeNull()
  })

  it('is view only on a host that cannot revert', async () => {
    show({ capabilities: [] })

    expect(await screen.findByText(/needs a newer Quirky/)).toBeInTheDocument()
    expect(await screen.findByText('const delay = 200')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /Revert|Select all|Delete/ })).toBeNull()
  })

  it('is view only for a turn the host gave no review', async () => {
    show({ body: changes(null) })

    expect(await screen.findByText(/can't revert changes from this turn/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})

describe('tab states', () => {
  it('names the others who were active', async () => {
    show({
      body: changes({
        otherWriters: [
          { kind: 'chat', name: 'Claude' },
          { kind: 'editor-save', name: LOCK }
        ]
      })
    })

    expect(
      await screen.findByText(
        `Claude was also working in this workspace during this turn, and you saved ${LOCK} in the editor.`
      )
    ).toBeInTheDocument()
  })

  it('says when no file changed', async () => {
    show({ body: changes({}, []) })

    expect(await screen.findByText("No files changed outside Pi's own edits.")).toBeInTheDocument()
  })

  it('reads a turn older than the loaded history from the host', async () => {
    mocks.readItem.mockResolvedValue(journalRow('changes', 2, changes()))
    show({ body: null })

    expect(await box('line 40', LOCK)).toBeInTheDocument()
  })

  it('says so when the turn expires while the tab is open', async () => {
    show()
    await box('line 40', LOCK)

    act(() => {
      fakeHost.batch([journalRow('changes', 3, changes({ viewOnly: 'expired' }), { revision: 2 })])
    })

    expect(await screen.findByText(/These changes are no longer available/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /Revert|Select all|Delete/ })).toBeNull()
  })

  it('reads an older turn again when a later turn ends, and finds it expired', async () => {
    const row = journalRow('changes', 2, changes())
    mocks.readItem.mockResolvedValue(row)
    show({ body: null })
    await box('line 40', LOCK)
    mocks.readItem.mockResolvedValue({
      ...row,
      revision: 2,
      body: changes({ viewOnly: 'expired' })
    })

    act(() => {
      fakeHost.batch([journalRow('later', 90, { ...changes(), turnId: 'turn-51' })])
    })

    expect(await screen.findByText(/These changes are no longer available/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it.each([
    ['the turn record is gone', { body: null }],
    ['the snapshots are gone', { diff: () => ({ ok: false, reason: 'gone' }) }],
    ['the card says the turn expired', { body: changes({ viewOnly: 'expired' }) }]
  ])('says the changes are gone when %s', async (_case, options) => {
    show(options)

    expect(
      await screen.findByText(
        'These changes are no longer available. Quirky keeps them for a limited time.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('shows loading, then offers Retry when a file read fails', async () => {
    let fail = true
    show({
      diff: (_method, params) =>
        fail && params.path === SOURCE ? { ok: false, reason: 'failed' } : undefined
    })
    expect(screen.getByText('Loading changes')).toBeInTheDocument()

    const retry = await screen.findByRole('button', { name: 'Retry' })
    fail = false
    fireEvent.click(retry)

    expect(await box('line 12', SOURCE)).toBeInTheDocument()
  })

  it('goes back to the chat', async () => {
    const chat = { id: 'chat-tab', contentType: 'agent-session', entityId: 'session-1' }
    // SAFETY: the tab only looks for a chat tab by type and session id.
    useAppStore.setState({ unifiedTabsByWorktree: { 'wt-1': [chat as never] } })
    show()
    await box('line 40', LOCK)
    fireEvent.click(button('Back to chat'))

    expect(mocks.backToChat).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      sessionId: 'session-1',
      target: { kind: 'local' }
    })
  })
})

describe('closing the tab', () => {
  it('drops what the tab was holding', async () => {
    const open: OpenFile = {
      id: 'tab-1',
      filePath: 'tab-1',
      relativePath: 'Changed during this turn',
      worktreeId: 'wt-1',
      language: 'plaintext',
      isDirty: false,
      mode: 'turn-changes'
    }
    const store = createStore<{ openFiles: OpenFile[] }>()(() => ({ openFiles: [open] }))
    // SAFETY: cleanup reads only openFiles for a tab with no editor model.
    const detach = attachClosedEditorTabCleanup(store as never)
    show()
    await selectAll()
    cleanup()

    store.setState({ openFiles: [] })

    await waitFor(() => expect(useTurnChangesTabStore.getState().views['tab-1']).toBeUndefined())
    detach()
  })

  const many = Array.from({ length: 6 }, (_, index) => ({
    path: `src/file-${index}.ts`,
    status: 'modified' as const
  }))

  function holdReads(): { diff: Answer; answerAll: () => Promise<void> } {
    const held: (() => void)[] = []
    return {
      diff: () =>
        new Promise((resolve) =>
          held.push(() => resolve({ ok: true, patch: PATCHES[SOURCE], truncated: false }))
        ),
      answerAll: () =>
        act(async () => {
          for (const answer of held.splice(0)) {
            answer()
          }
          await new Promise((resolve) => setTimeout(resolve))
        })
    }
  }

  function close(): void {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    dropTurnChangesTab('tab-1')
  }

  it('stops the queued reads and keeps nothing from the ones in flight', async () => {
    onScreen.only = []
    const reads = holdReads()
    show({ body: changes({}, many), diff: reads.diff })
    fireEvent.click(await screen.findByRole('button', { name: 'Select all changes' }))
    await waitFor(() => expect(fakeHost.calls('agentSession.turnDiff')).toHaveLength(4))

    close()
    await reads.answerAll()

    expect(fakeHost.calls('agentSession.turnDiff')).toHaveLength(4)
    expect(useTurnChangesTabStore.getState().views['tab-1']).toBeUndefined()
  })

  it('keeps reads left over from the closed tab out of the reopened one', async () => {
    onScreen.only = []
    const reads = holdReads()
    show({ body: changes({}, many), diff: reads.diff })
    fireEvent.click(await screen.findByRole('button', { name: 'Select all changes' }))
    await waitFor(() => expect(fakeHost.calls('agentSession.turnDiff')).toHaveLength(4))
    close()

    onScreen.only = null
    show({
      body: changes({}, many),
      diff: () => ({ ok: true, patch: PATCHES[SOURCE], truncated: false })
    })
    expect(await box('line 12', 'src/file-5.ts')).not.toBeChecked()
    await reads.answerAll()

    for (const each of screen.getAllByRole('checkbox')) {
      expect(each).not.toBeChecked()
    }
    expect(button('Revert selected')).toBeDisabled()
  })

  it('keeps a revert reply for the closed tab out of the reopened one', async () => {
    let answer: (reply: unknown) => void = () => {}
    show({ revert: () => new Promise((resolve) => (answer = resolve)) })
    await selectAll()
    fireEvent.click(button('Revert selected (3)'))
    await waitFor(() => expect(fakeHost.calls('agentSession.turnRevert')).toHaveLength(1))
    const answerClosedTab = answer
    close()

    show()
    await box('line 12', SOURCE)
    await act(async () => {
      answerClosedTab({ ok: true, files: [{ path: SOURCE, state: 'reverted' }] })
      await new Promise((resolve) => setTimeout(resolve))
    })

    expect(screen.queryByText(/changes? reverted/)).toBeNull()
    expect(screen.queryByText('Line 12, reverted')).toBeNull()
  })
})

describe('behavioral changes', () => {
  it('reads and marks the lines of a change in a file that is off screen', async () => {
    onScreen.only = [LOCK]
    show({
      body: { ...changes(), fromTree: 'a'.repeat(40), toTree: 'b'.repeat(40) },
      capabilities: [
        AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY,
        AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY
      ],
      behavior: (_method, { turnId, pair }) => ({
        version: 1,
        turnId,
        pair,
        behavior: readyBehavior()
      })
    })
    const change = await screen.findByRole('button', { name: /^Show change: Retry limit changed/ })
    await box('line 40', LOCK)
    expect(screen.queryByText('const delay = 200')).toBeNull()

    fireEvent.click(change)

    const line = await screen.findByText('const delay = 200')
    expect(line.closest('[aria-current="true"]')).not.toBeNull()
    expect(screen.getByRole('checkbox', { name: `Revert line 12 in ${SOURCE}` })).not.toBeChecked()
    expect(fakeHost.calls('agentSession.turnRevert')).toEqual([])
  })
})
