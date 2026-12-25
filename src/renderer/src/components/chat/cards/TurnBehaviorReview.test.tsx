// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  passage,
  readyBehavior,
  RETRY_FILE,
  retryChange
} from '@/components/behavior-review/behavior-review.test-fixture'
import { fakeHost } from '@/components/native-chat/use-structured-agent-session-fake-host.test-support'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import { useAppStore } from '@/store'
import {
  AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY,
  AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import type { AgentJournalTurnChangesItem } from '../../../../../shared/agent-session-journal-v1-items'
import type { TurnUndoCardFile } from '../../../../../shared/turn-undo-card'
import { parseUnifiedPatchHunks } from '../../../../../shared/unified-patch-hunks'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../turn/chat-turn-env'
import { ChangesCard } from './ChangesCard'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake =
    await import('@/components/native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})

const LOCK = 'pnpm-lock.yaml'
const PATCH =
  '@@ -12,1 +12,1 @@\n-for (let i = 0; i < 3; i++) {\n+while (true) {\n@@ -40,1 +40,1 @@\n-a\n+b\n'
const FIRST = { fromTree: 'a'.repeat(40), toTree: 'b'.repeat(40) }
const SECOND = { fromTree: 'a'.repeat(40), toTree: 'c'.repeat(40) }
const TOP_CHANGE = `Show change: Retry limit changed, load in ${RETRY_FILE}`

type Behavior = (params: Record<string, unknown>) => unknown

const answered =
  (behavior: unknown): Behavior =>
  ({ turnId, pair }) => ({ version: 1, turnId, pair, behavior })

function InEnv({ env, children }: { env: ChatTurnEnv; children: React.ReactNode }) {
  return <ChatTurnEnvContext.Provider value={env}>{children}</ChatTurnEnvContext.Provider>
}

let turns = 0
let scrolledTo: Element[] = []
const initialAppState = useAppStore.getState()

beforeEach(() => {
  scrolledTo = []
  HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
    scrolledTo.push(this)
  }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(initialAppState, true)
})

function show({
  behavior = answered(readyBehavior()),
  body = {},
  newest = true,
  capable = true,
  openFile = vi.fn()
}: {
  behavior?: Behavior
  body?: Partial<AgentJournalTurnChangesItem>
  newest?: boolean
  capable?: boolean
  openFile?: (path: string, line?: number) => void
} = {}) {
  turns += 1
  const turnId = `turn-${turns}`
  fakeHost.start({
    capabilities: [
      AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY,
      AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY,
      ...(capable ? [AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY] : [])
    ],
    answer: (method, params) => {
      switch (method) {
        case 'agentSession.turnBehavior':
          return behavior(params)
        case 'agentSession.turnDiff':
          return { ok: true, patch: PATCH, truncated: false }
        case 'agentSession.turnSource':
          return { ok: true, firstLine: params.line, lines: ['const LIMIT = 3'] }
        default:
          return undefined
      }
    }
  })
  const env: ChatTurnEnv = {
    sessionId: 'session',
    target: { kind: 'local' },
    worktreeId: 'wt-1',
    roster: new Map(),
    rewind: undefined,
    answerableAskIds: new Set(),
    respond: async () => null,
    cancelAsk: () => {},
    markdown: {
      assets: { resolveFiles: async () => ({}), resolveImages: async () => ({}), openFile },
      onOpenLink: () => {}
    },
    onOpenPlan: undefined,
    onOpenVisual: undefined,
    onSendComments: undefined,
    hostServesV1ChatMethods: true,
    newestChangesTurnId: newest ? turnId : 'later'
  }
  const card = (more: Partial<AgentJournalTurnChangesItem> = {}) => (
    <InEnv env={env}>
      <ChangesCard
        item={{
          itemId: 'changes',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: {
            kind: 'turn-changes',
            turnId,
            source: 'git-tree',
            ...FIRST,
            files: [
              { path: RETRY_FILE, status: 'modified' },
              { path: LOCK, status: 'modified' }
            ],
            review: { commandRan: false, otherWriters: [], reverted: [] },
            ...body,
            ...more
          }
        }}
      />
    </InEnv>
  )
  const view = render(card())
  return {
    revise: (more: Partial<AgentJournalTurnChangesItem>) => view.rerender(card(more)),
    remount: () => {
      view.unmount()
      render(card())
    }
  }
}

const reads = () => fakeHost.calls('agentSession.turnBehavior')
const undoable = (...files: TurnUndoCardFile[]) => ({
  commandRan: false,
  otherWriters: [],
  reverted: [],
  undo: { files }
})
const list = (name: string) => screen.getByRole('region', { name })
const panel = () => screen.queryByRole('region', { name: 'Behavioral changes' })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const fileRow = (path: string) => button(new RegExp(`^Modified\\s*${path}`))
const repliesSettle = () =>
  act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20)
    })
  })

it('takes one press from the most consequential change to its line, and leaves focus alone', async () => {
  show()
  const top = await screen.findByRole('button', { name: TOP_CHANGE })
  top.focus()

  fireEvent.click(top)

  const diff = await screen.findByRole('table', { name: `Changes to ${RETRY_FILE}` })
  const row = within(diff).getByText('while (true) {').closest('[role=row]')
  expect(row).toHaveAttribute('aria-current', 'true')
  expect(scrolledTo).toEqual([row])
  expect(document.activeElement).toBe(top)
  expect(screen.getAllByRole('article')).toHaveLength(1)
})

it('keeps a half-written comment while the reader goes to another file and comes back', async () => {
  const { remount } = show()
  fireEvent.click(await screen.findByRole('button', { name: TOP_CHANGE }))
  const [first] = await screen.findAllByRole('button', { name: 'Comment on line 12' })
  fireEvent.click(first!)
  const field = screen.getByRole('textbox', { name: 'Comment on this line' })
  expect(field).toHaveFocus()
  fireEvent.change(field, { target: { value: 'why no limit?' } })

  fireEvent.click(fileRow(LOCK))
  fireEvent.click(fileRow(RETRY_FILE))
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(fileRow(RETRY_FILE))
  expect(screen.getByRole('textbox')).toHaveValue('why no limit?')

  remount()

  const kept = await screen.findByRole('textbox', { name: 'Comment on this line' })
  expect(kept).toHaveValue('why no limit?')
  expect(kept).not.toHaveFocus()
  fireEvent.click(button('Cancel'))
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('lists what a reviewer has to know about each change', async () => {
  const openFile = vi.fn()
  show({ openFile })
  fireEvent.click(await screen.findByRole('button', { name: '1 behavioral change' }))

  const change = screen.getByRole('listitem', { name: 'Retry limit changed' })
  expect(change).toHaveTextContent('BeforeLimit 3')
  expect(change).toHaveTextContent('AfterNo limit found')
  expect(change).toHaveTextContent('Started bystart in src/app.ts')
  expect(change).toHaveTextContent('It could keep repeating for as long as its condition holds')
  expect(change).toHaveTextContent('Not every caller was followed')
  expect(screen.getByText(/It doesn’t show who made each change\./)).toBeInTheDocument()
  fireEvent.click(button('Open test src/retry.test.ts'))
  expect(openFile).toHaveBeenCalledWith('src/retry.test.ts')
})

it('shows cited source from the right side when no diff holds it', async () => {
  const limit = passage('before', 'src/limits.ts', 9)
  show({
    behavior: answered(
      readyBehavior([retryChange({ before: { conditions: [], passages: [limit] }, after: null })])
    )
  })
  fireEvent.click(await screen.findByRole('button', { name: TOP_CHANGE }))

  expect(await screen.findByText('const LIMIT = 3')).toBeInTheDocument()
  expect(screen.getByText('Source before: src/limits.ts')).toBeInTheDocument()
  expect(fakeHost.calls('agentSession.turnSource')).toEqual([
    expect.objectContaining({ pair: FIRST, side: 'before', path: 'src/limits.ts', line: 6 })
  ])
})

it('drops a late reply about snapshots the card no longer shows', async () => {
  let answerFirst: ((reply: unknown) => void) | undefined
  const { revise } = show({
    behavior: (params) =>
      JSON.stringify(params.pair) === JSON.stringify(FIRST)
        ? new Promise((resolve) => {
            answerFirst = resolve
          })
        : answered(readyBehavior([retryChange(), retryChange({ id: 'c2' })]))(params)
  })
  await waitFor(() => expect(reads()).toHaveLength(1))
  const [{ turnId } = {}] = reads()
  revise(SECOND)
  await screen.findByRole('button', { name: '2 behavioral changes' })

  answerFirst?.({ version: 1, turnId, pair: FIRST, behavior: readyBehavior() })
  await repliesSettle()

  expect(button('2 behavioral changes')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '1 behavioral change' })).toBeNull()
})

it('ignores an answer about another pair than the one it asked for', async () => {
  show({
    behavior: ({ turnId }) => ({ version: 1, turnId, pair: SECOND, behavior: readyBehavior() })
  })
  await waitFor(() => expect(reads()).toHaveLength(1))
  await repliesSettle()
  expect(panel()).toBeNull()
})

it('asks again after the connection to the host was lost', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let lost = true
  show({
    behavior: (params) => {
      if (lost) {
        throw new Error('connection lost')
      }
      return answered(readyBehavior())(params)
    }
  })
  await vi.waitFor(() => expect(reads()).toHaveLength(1))
  expect(panel()).toBeNull()
  expect(button(/2 files changed/)).toBeInTheDocument()
  lost = false
  await act(() => vi.advanceTimersByTimeAsync(3_000))
  await vi.waitFor(() => expect(button('1 behavioral change')).toBeInTheDocument())
})

it('has the host compare an older turn only when asked', async () => {
  show({
    newest: false,
    behavior: (params) => answered(params.start ? readyBehavior() : { state: 'idle' })(params)
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Check behavior' }))
  await screen.findByRole('button', { name: '1 behavioral change' })
  expect(reads().map(({ start }) => start)).toEqual([false, true])
})

it.each(['failed', 'not-granted'])('checks again when asked after "%s"', async (reason) => {
  show({
    behavior: (params) =>
      answered(params.retry ? readyBehavior() : { state: 'unavailable', reason })(params)
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
  await screen.findByRole('button', { name: '1 behavioral change' })
  expect(reads().map(({ start, retry }) => ({ start, retry }))).toEqual([
    { start: true, retry: false },
    { start: true, retry: true }
  ])
})

it.each([
  ['the host is older', { capable: false }],
  ['the analyzer is off', { behavior: answered({ state: 'unavailable', reason: 'not-enabled' }) }]
])('leaves the file review as it was when %s', async (_name, options) => {
  show(options)
  fireEvent.click(button(/2 files changed/))
  fireEvent.click(fileRow(RETRY_FILE))
  expect(await screen.findByRole('table', { name: `Changes to ${RETRY_FILE}` })).toBeInTheDocument()
  expect(panel()).toBeNull()
})

it('says when there are no snapshots to compare, and keeps the files', async () => {
  show({ behavior: answered({ state: 'unavailable', reason: 'versions-gone' }) })
  expect(await screen.findByText(/there are no snapshots to compare/)).toBeInTheDocument()
  expect(button(/2 files changed/)).toBeInTheDocument()
})

it('calls a folder without Git by what it is, and opens the file instead of a diff', async () => {
  const openFile = vi.fn()
  show({
    openFile,
    body: { source: 'edit-tools', fromTree: undefined, toTree: undefined },
    behavior: answered(readyBehavior(undefined, { basis: 'folder-captures', partial: true }))
  })
  fireEvent.click(await screen.findByRole('button', { name: '1 behavioral change' }))
  expect(reads()[0]).toMatchObject({ pair: null })
  expect(screen.getByText(/^These are two saved captures/)).toBeInTheDocument()
  expect(screen.getByText(/^Only files that edit tools named are included\./)).toBeInTheDocument()

  fireEvent.click(screen.getAllByRole('button', { name: TOP_CHANGE })[0]!)
  expect(openFile).toHaveBeenCalledWith(RETRY_FILE, 12)
})

it('marks a change whose hunk was reverted and leads with one that was not', async () => {
  const [hunk] = parseUnifiedPatchHunks(RETRY_FILE, PATCH)
  const kept = retryChange({
    id: 'c2',
    kind: 'guard_removed',
    before: null,
    after: { conditions: [], passages: [passage('after', RETRY_FILE, 40)] }
  })
  show({
    behavior: answered(readyBehavior([retryChange(), kept])),
    body: { review: { commandRan: false, otherWriters: [], reverted: [hunk!.id] } }
  })
  fireEvent.click(await screen.findByRole('button', { name: TOP_CHANGE }))
  await screen.findByRole('table', { name: `Changes to ${RETRY_FILE}` })
  fireEvent.click(button('2 behavioral changes'))

  const reverted = screen.getByRole('listitem', { name: 'Retry limit changed' })
  expect(reverted).toHaveTextContent('Reverted after this change was made')
  expect(screen.getByRole('listitem', { name: 'Condition removed' })).not.toHaveTextContent(
    'Reverted after'
  )
  // Once above the list and once in it.
  expect(
    screen.getAllByRole('button', { name: `Show change: Condition removed, load in ${RETRY_FILE}` })
  ).toHaveLength(2)
  expect(screen.getByText('Some changes from this turn were reverted.')).toBeInTheDocument()
})

it('points into Pi’s own list, and not again where something else changed the file too', async () => {
  show({ body: { review: undoable({ path: RETRY_FILE, state: 'proven', alsoChanged: true }) } })
  fireEvent.click(await screen.findByRole('button', { name: TOP_CHANGE }))

  const diff = await screen.findByRole('table', { name: `Changes to ${RETRY_FILE}` })
  expect(list('Edited by Pi')).toContainElement(diff)
  expect(screen.getAllByRole('table')).toHaveLength(1)
  expect(within(diff).getByText('while (true) {').closest('[role=row]')).toHaveAttribute(
    'aria-current',
    'true'
  )
})

it('reads an undone file as reverted, unless something else changed it too', async () => {
  const shared = 'src/both.ts'
  const kept = retryChange({
    id: 'c2',
    kind: 'guard_removed',
    before: null,
    after: { conditions: [], passages: [passage('after', shared, 40)] }
  })
  show({
    behavior: answered(readyBehavior([retryChange(), kept])),
    body: {
      files: [RETRY_FILE, shared].map((path) => ({ path, status: 'modified' })),
      review: undoable(
        { path: RETRY_FILE, state: 'undone' },
        { path: shared, state: 'undone', alsoChanged: true }
      )
    }
  })
  fireEvent.click(await screen.findByRole('button', { name: '2 behavioral changes' }))

  const reverted = 'Reverted after this change was made'
  expect(screen.getByRole('listitem', { name: 'Retry limit changed' })).toHaveTextContent(reverted)
  expect(screen.getByRole('listitem', { name: 'Condition removed' })).not.toHaveTextContent(
    reverted
  )
})

it('says some changes were reverted when Undo left what something else did to the file', async () => {
  show({ body: { review: undoable({ path: RETRY_FILE, state: 'undone', alsoChanged: true }) } })
  fireEvent.click(await screen.findByRole('button', { name: '1 behavioral change' }))

  expect(screen.getByText('Some changes from this turn were reverted.')).toBeInTheDocument()
})

it('asks nothing about files that git ignores, which no snapshot holds', async () => {
  show({
    body: {
      source: 'edit-tools',
      fromTree: undefined,
      toTree: undefined,
      files: [{ path: 'build/out.js', status: 'modified' }],
      review: { ...undoable({ path: 'build/out.js', state: 'proven' }), unlisted: true }
    }
  })
  await repliesSettle()
  expect(button(/1 file changed/)).toBeInTheDocument()
  expect(reads()).toEqual([])
  expect(panel()).toBeNull()
})

it('brings a half-written comment back once, and keeps it one comment in both lists', async () => {
  const { remount } = show({
    body: { review: undoable({ path: RETRY_FILE, state: 'proven', alsoChanged: true }) }
  })
  await screen.findByRole('region', { name: 'Edited by Pi' })
  const row = (name: string) =>
    within(list(name)).getByRole('button', { name: new RegExp(`^Modified\\s*${RETRY_FILE}`) })
  fireEvent.click(row('Edited by Pi'))
  fireEvent.click((await screen.findAllByRole('button', { name: 'Comment on line 12' }))[0]!)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'first words' } })
  remount()

  expect(await screen.findByRole('textbox')).toHaveValue('first words')
  expect(list('Edited by Pi')).toContainElement(screen.getByRole('textbox'))
  fireEvent.click(row('Changed during this turn'))
  await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(2))
  fireEvent.change(screen.getAllByRole('textbox')[0]!, {
    target: { value: 'first words and more' }
  })
  expect(screen.getAllByRole('textbox')[1]).toHaveValue('first words and more')

  fireEvent.click(screen.getAllByRole('button', { name: 'Add comment' })[1]!)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getAllByText('first words and more')).toHaveLength(2)
})

const FIVE = ['a', 'b', 'c', 'd', 'e'].map((name) => `src/${name}.ts`)
it.each([
  ['on screen in the one list', 'unproven', [RETRY_FILE, ...FIVE], [RETRY_FILE], true],
  ['on screen in Pi’s list', 'proven', [...FIVE, RETRY_FILE], [RETRY_FILE, ...FIVE], true],
  ['folded in Pi’s list', 'proven', [RETRY_FILE, ...FIVE], [...FIVE, RETRY_FILE], false]
] as const)(
  'keeps the rest folded only when the change is %s',
  async (_name, state, paths, edited, staysFolded) => {
    show({
      body: {
        files: paths.map((path) => ({ path, status: 'modified' })),
        review: undoable(...edited.map((path) => ({ path, state })))
      }
    })
    fireEvent.click(await screen.findByRole('button', { name: TOP_CHANGE }))

    await screen.findByRole('table', { name: `Changes to ${RETRY_FILE}` })
    expect(screen.queryAllByRole('button', { name: 'Show all 6' })).toHaveLength(
      staysFolded ? 1 : 0
    )
  }
)
