// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fakeHost,
  journalRow,
  userRow
} from '@/components/native-chat/use-structured-agent-session-fake-host.test-support'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import { useAppStore } from '@/store'
import {
  AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY,
  AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalTurnChangesItem } from '../../../../../shared/agent-session-journal-v1-items'
import type { TurnChangesReview } from '../../../../../shared/turn-changes-review'
import { parseUnifiedPatchHunks } from '../../../../../shared/unified-patch-hunks'
import {
  AGENT_SESSION_CHECKLIST_CAPABILITY,
  verificationChecklistBody
} from '../../../../../shared/verification-checklist'
import { STALE_PASS_CHECKLIST } from '../../../../../shared/verification-checklist.test-fixture'
import { projectChatTurns } from '../chat-turns'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../turn/chat-turn-env'
import { ChatTurnList } from '../turn/ChatTurnList'
import {
  EMPTY_TURN_CHANGES_TAB_VIEW,
  useTurnChangesTabStore
} from '../turn-changes-tab/turn-changes-tab-store'
import { ChangesCard } from './ChangesCard'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake =
    await import('@/components/native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})

const PATCH =
  '@@ -12,1 +12,1 @@\n-const delay = 400\n+const delay = 200\n@@ -40,1 +40,1 @@\n-a\n+b\n'

type Files = AgentJournalTurnChangesItem['files']

const modified = (path: string): Files[number] => ({
  path,
  status: 'modified',
  added: 2,
  removed: 1
})

const TWO: Files = [modified('src/retry.ts'), modified('pnpm-lock.yaml')]
const SIX: Files = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => modified(`src/${name}.ts`))

const initialAppState = useAppStore.getState()
let turns = 0

afterEach(() => {
  cleanup()
  useAppStore.setState(initialAppState, true)
  useTurnChangesTabStore.setState({ views: {} })
})

type Options = {
  files?: Files
  /** null draws an item no host reviewed. */
  review?: Partial<TurnChangesReview> | null
  source?: AgentJournalTurnChangesItem['source']
  canRevert?: boolean
  canCheck?: boolean
  env?: Partial<ChatTurnEnv>
}

const chatEnv = (more: Partial<ChatTurnEnv> = {}): ChatTurnEnv => ({
  sessionId: 'session',
  target: { kind: 'local' },
  worktreeId: 'wt-1',
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: async () => null,
  cancelAsk: () => {},
  markdown: { assets: undefined, onOpenLink: () => {} },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  hostServesV1ChatMethods: true,
  ...more
})

function InEnv({ env, children }: { env: ChatTurnEnv; children: React.ReactNode }) {
  return <ChatTurnEnvContext.Provider value={env}>{children}</ChatTurnEnvContext.Provider>
}

function show(options: Options = {}): {
  turnId: string
  redraw: () => void
  /** The host's next revision of the card, saying the turn expired. */
  expire: () => void
} {
  turns += 1
  const turnId = `turn-${turns}`
  fakeHost.start({
    capabilities: [
      AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY,
      ...(options.canCheck ? [AGENT_SESSION_CHECKLIST_CAPABILITY] : []),
      ...(options.canRevert === false ? [] : [AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY])
    ],
    answer: (method) =>
      method === 'agentSession.turnDiff' ? { ok: true, patch: PATCH, truncated: false } : undefined
  })
  const env = chatEnv(options.env)
  const review = options.review === undefined ? {} : options.review
  const item = {
    itemId: 'changes',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'turn-changes' as const,
      turnId,
      source: options.source ?? 'git-tree',
      files: options.files ?? TWO,
      ...(review === null
        ? {}
        : { review: { commandRan: false, otherWriters: [], reverted: [], ...review } })
    }
  }
  const card = (drawn: typeof item = item) => (
    <InEnv env={env}>
      <ChangesCard item={drawn} />
    </InEnv>
  )
  const view = render(card())
  return {
    turnId,
    redraw: () => {
      view.unmount()
      render(card())
    },
    expire: () => {
      const review: TurnChangesReview = {
        commandRan: false,
        otherWriters: [],
        reverted: [],
        viewOnly: 'expired'
      }
      view.rerender(card({ ...item, revision: 2, body: { ...item.body, review } }))
    }
  }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const noButton = (name: string | RegExp) =>
  expect(screen.queryByRole('button', { name })).toBeNull()

async function commentOnAddedLine(path: RegExp): Promise<void> {
  fireEvent.click(button(path))
  const [comment] = await screen.findAllByRole('button', { name: 'Comment on line 12' })
  fireEvent.click(comment!)
  fireEvent.change(screen.getByRole('textbox', { name: 'Comment on this line' }), {
    target: { value: 'why 200?' }
  })
  fireEvent.click(button('Add comment'))
}

describe('ChangesCard without a review', () => {
  it('lists every file at once and sends line comments', async () => {
    const onSendComments = vi.fn(() => true)
    show({ review: null, files: SIX, env: { onSendComments } })

    expect(screen.getByRole('article', { name: 'Changes: 6 files' })).toBeInTheDocument()
    expect(screen.getByText('src/f.ts')).toBeInTheDocument()
    noButton(/^(Review|View diff|Show all)/)
    await commentOnAddedLine(/src\/a\.ts/)
    fireEvent.click(button('Send 1 comment to agent'))

    expect(onSendComments).toHaveBeenCalledWith(expect.stringContaining('why 200?'))
  })
})

const OLDER_HOST = 'This host’s Quirky is older and can’t check these changes.'

describe('ChangesCard beside a host that may not judge checks', () => {
  it('says so when the host is too old', async () => {
    show()
    await expect(screen.findByText(OLDER_HOST)).resolves.toBeInTheDocument()
  })

  it('says nothing when the host can', async () => {
    show({ canCheck: true })
    await waitFor(() => expect(button(/2 files changed/)).toBeInTheDocument())
    expect(screen.queryByText(OLDER_HOST)).toBeNull()
  })

  it('says once that changes without any checklist weren’t judged, and never beside one', async () => {
    const changes = (
      turnId: string,
      more: Partial<AgentJournalTurnChangesItem> = {}
    ): AgentJournalTurnChangesItem => ({
      kind: 'turn-changes',
      turnId,
      source: 'git-tree',
      files: [modified('src/retry.ts')],
      ...more
    })
    const draw = (...rows: AgentJournalRenderItem[]) => {
      fakeHost.start({ capabilities: [AGENT_SESSION_CHECKLIST_CAPABILITY] })
      const turns = projectChatTurns(rows, { sessionAgent: 'pi' })
      const drawn = render(
        <TooltipProvider>
          <InEnv env={chatEnv()}>
            <ChatTurnList turns={turns} isWorking={false} />
          </InEnv>
        </TooltipProvider>
      )
      return drawn.container
    }
    const rows = [
      userRow('u1', 1, 'fix the retry'),
      journalRow('changes-1', 2, changes('turn-1')),
      userRow('u2', 3, 'and the test'),
      journalRow('changes-2', 4, changes('turn-2'))
    ]
    draw(...rows)
    expect(await screen.findAllByText(/Quirky hasn’t judged these changes/)).toHaveLength(1)

    cleanup()
    // No check judges a file that git ignores, with or without a list of them.
    const ignored = {
      source: 'edit-tools' as const,
      files: [modified('build/out.txt')],
      review: { commandRan: false, otherWriters: [], reverted: [], unlisted: true as const }
    }
    const unlisted = draw(
      userRow('u1', 1, 'write the build'),
      journalRow('changes-1', 2, changes('turn-1', ignored))
    )
    await act(async () => {})
    expect(unlisted).toHaveTextContent('1 file changed')
    expect(unlisted).not.toHaveTextContent('Quirky hasn’t judged')

    cleanup()
    const listed = draw(
      ...rows,
      journalRow('checks', 5, verificationChecklistBody(STALE_PASS_CHECKLIST))
    )
    await act(async () => {})
    expect(listed).toHaveTextContent('Unit tests')
    expect(listed).not.toHaveTextContent('Quirky hasn’t judged')
  })
})

describe('ChangesCard for a turn that can be reviewed', () => {
  it('draws one or two files as a line that opens to show them', () => {
    show()

    expect(screen.queryByText('src/retry.ts')).toBeNull()
    const line = button(/2 files changed/)
    expect(line).toHaveTextContent('+4')
    expect(line).toHaveTextContent('−2')
    expect(line).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(line)

    expect(line).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('src/retry.ts')).toBeInTheDocument()
    expect(screen.getByText('pnpm-lock.yaml')).toBeInTheDocument()
  })

  it('heads three or more files and holds back all but the first four', () => {
    show({ files: SIX })

    expect(screen.getByRole('heading', { name: 'Changed during this turn' })).toBeInTheDocument()
    expect(screen.getByText('src/d.ts')).toBeInTheDocument()
    expect(screen.queryByText('src/e.ts')).toBeNull()

    fireEvent.click(button('Show all 6'))

    expect(screen.getByText('src/f.ts')).toBeInTheDocument()
    noButton('Show all 6')
  })

  it('offers no Show all when four files are all there are', () => {
    show({ files: SIX.slice(0, 4) })

    expect(screen.getByText('src/d.ts')).toBeInTheDocument()
    noButton(/^Show all/)
  })

  it('opens the turn in its tab from Review', async () => {
    const { turnId } = show()

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))

    expect(useAppStore.getState().openFiles).toMatchObject([
      {
        mode: 'turn-changes',
        worktreeId: 'wt-1',
        turnChanges: { target: { kind: 'local' }, sessionId: 'session', turnId }
      }
    ])
  })

  it.each([
    ['the turn is view only', { review: { viewOnly: 'snapshot-late' as const } }],
    ['the host cannot revert', { canRevert: false }]
  ])('offers View diff instead when %s', (_case, options) => {
    show(options)

    noButton('Review')
    fireEvent.click(button('View diff'))

    expect(useAppStore.getState().openFiles).toMatchObject([{ mode: 'turn-changes' }])
  })

  it.each([
    ['an older host cannot serve patches', { env: { hostServesV1ChatMethods: false } }],
    ['the turn kept no snapshot to read', { source: 'edit-tools' as const }],
    ['the chat has no workspace to open a tab in', { env: { worktreeId: null } }]
  ])('offers no button when %s', (_case, options) => {
    show(options)

    noButton(/^(Review|View diff)$/)
  })

  it('lists an expired turn’s files and says its changes are gone, with no way in', async () => {
    show({ review: { viewOnly: 'expired', reverted: ['src/retry.ts'] } })

    expect(
      screen.getByText(
        'These changes are no longer available. Quirky keeps them for a limited time.'
      )
    ).toBeInTheDocument()
    fireEvent.click(button(/2 files changed/))

    expect(screen.getByText('src/retry.ts')).toBeInTheDocument()
    expect(screen.getByText('pnpm-lock.yaml')).toBeInTheDocument()
    expect(screen.getByText('reverted')).toBeInTheDocument()
    noButton(/^(Review|View diff)$/)
    noButton(/retry\.ts|pnpm-lock/)
    expect(fakeHost.calls('agentSession.turnDiff')).toEqual([])
  })

  it('closes a diff that was open when its turn expired', async () => {
    const { expire } = show({ files: [modified('src/retry.ts')] })
    fireEvent.click(button(/1 file changed/))
    fireEvent.click(button(/src\/retry\.ts/))
    await screen.findByRole('table')

    expire()

    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText('src/retry.ts')).toBeInTheDocument()
  })

  it('says it cannot tell who made the changes when a command ran', () => {
    show({ review: { commandRan: true } })

    expect(
      screen.getByText("A command ran in this turn. Quirky can't tell who made these changes.")
    ).toBeInTheDocument()
  })

  it('says what a command changed cannot be listed outside Git, even with no files', () => {
    show({ files: [], source: 'edit-tools', review: { viewOnly: 'not-git', commandRan: true } })

    expect(screen.getByRole('article')).toHaveTextContent(
      "A command ran, and Quirky can't list what it changed."
    )
    noButton(/./)
  })

  it('draws nothing for an empty list with nothing to explain', () => {
    show({ files: [], review: { commandRan: true } })

    expect(screen.queryByRole('article')).toBeNull()
  })

  it('marks a file the review names as reverted, without reading a patch', () => {
    show({ review: { reverted: ['src/retry.ts'] } })
    fireEvent.click(button(/2 files changed/))

    expect(button(/src\/retry\.ts/)).toHaveTextContent('reverted')
    expect(button(/pnpm-lock/)).not.toHaveTextContent('reverted')
    expect(screen.queryByText('All changes were reverted.')).toBeNull()
    expect(fakeHost.calls('agentSession.turnDiff')).toEqual([])
  })

  it('says so when every file was reverted', () => {
    show({ review: { reverted: ['src/retry.ts', 'pnpm-lock.yaml'] } })

    expect(screen.getByText('All changes were reverted.')).toBeInTheDocument()
  })

  it('marks a file reverted once a diff it read shows every change was', async () => {
    const reverted = parseUnifiedPatchHunks('src/retry.ts', PATCH).map((hunk) => hunk.id)
    show({ files: [modified('src/retry.ts')], review: { reverted } })
    fireEvent.click(button(/1 file changed/))
    expect(screen.queryByText('All changes were reverted.')).toBeNull()
    expect(fakeHost.calls('agentSession.turnDiff')).toEqual([])

    fireEvent.click(button(/src\/retry\.ts/))

    expect(await screen.findByText('All changes were reverted.')).toBeInTheDocument()
    expect(button(/src\/retry\.ts/)).toHaveTextContent('reverted')
  })

  it.each(['constructor', '__proto__', 'toString'])(
    'draws a changed file named %s and marks it once reverted',
    async (name) => {
      const reverted = parseUnifiedPatchHunks(name, PATCH).map((hunk) => hunk.id)
      show({ files: [modified('src/retry.ts'), modified(name)], review: { reverted } })
      fireEvent.click(button(/2 files changed/))
      fireEvent.click(button(/src\/retry\.ts/))
      await screen.findByRole('table')
      expect(button(new RegExp(name))).not.toHaveTextContent('reverted')

      fireEvent.click(button(new RegExp(name)))

      await waitFor(() => expect(button(new RegExp(name))).toHaveTextContent('reverted'))
    }
  )

  it('leaves a file with only some changes reverted unmarked', async () => {
    const [first] = parseUnifiedPatchHunks('src/retry.ts', PATCH)
    show({ files: [modified('src/retry.ts')], review: { reverted: [first!.id] } })
    fireEvent.click(button(/1 file changed/))
    fireEvent.click(button(/src\/retry\.ts/))
    await screen.findByRole('table')

    expect(button(/src\/retry\.ts/)).not.toHaveTextContent('reverted')
    expect(screen.queryByText('All changes were reverted.')).toBeNull()
  })

  it('knows a file was reverted from the patches its open tab read, also after the tab closes', async () => {
    const hunks = parseUnifiedPatchHunks('src/retry.ts', PATCH)
    const { turnId, redraw } = show({
      files: [modified('src/retry.ts')],
      review: { reverted: hunks.map((hunk) => hunk.id) }
    })
    act(() => {
      useAppStore.getState().openTurnChangesTab({
        target: { kind: 'local' },
        sessionId: 'session',
        turnId,
        worktreeId: 'wt-1'
      })
      const tabId = useAppStore.getState().openFiles[0]!.id
      useTurnChangesTabStore.setState({
        views: {
          [tabId]: {
            ...EMPTY_TURN_CHANGES_TAB_VIEW,
            patches: new Map([
              ['src/retry.ts', { state: 'ready', hunks, truncated: false, binary: false }]
            ])
          }
        }
      })
    })
    await waitFor(() => expect(screen.getByText('All changes were reverted.')).toBeInTheDocument())

    act(() => useTurnChangesTabStore.setState({ views: {} }))
    redraw()

    expect(screen.getByText('All changes were reverted.')).toBeInTheDocument()
    expect(fakeHost.calls('agentSession.turnDiff')).toEqual([])
  })

  it('takes line comments on its diffs and sends them', async () => {
    const onSendComments = vi.fn(() => true)
    show({ env: { onSendComments } })
    const line = button(/2 files changed/)
    fireEvent.click(line)
    await commentOnAddedLine(/src\/retry\.ts/)
    fireEvent.click(line)

    fireEvent.click(button('Send 1 comment to agent'))

    expect(onSendComments).toHaveBeenCalledWith(expect.stringContaining('why 200?'))
  })
})
