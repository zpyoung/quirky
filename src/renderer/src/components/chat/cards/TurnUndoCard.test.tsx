// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeHost } from '@/components/native-chat/use-structured-agent-session-fake-host.test-support'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import { useAppStore } from '@/store'
import {
  AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY,
  AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import type { TurnChangesReview } from '../../../../../shared/turn-changes-review'
import type { TurnUndoCardFile } from '../../../../../shared/turn-undo-card'
import type { TurnUndoPreviewFile } from '../../../../../shared/turn-undo'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../turn/chat-turn-env'
import { ChangesCard } from './ChangesCard'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake =
    await import('@/components/native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})

const initialAppState = useAppStore.getState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initialAppState, true)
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
  markdown: { assets: undefined, onOpenLink: () => {} },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  hostServesV1ChatMethods: true
}
const workingEnv: ChatTurnEnv = { ...env, isWorking: true }

function show({
  paths,
  undo,
  status = 'modified',
  review = {},
  isOlderHost = false,
  isWorking = false,
  answers = []
}: {
  paths: string[]
  undo: TurnUndoCardFile[]
  status?: 'added' | 'modified'
  review?: Partial<TurnChangesReview>
  isOlderHost?: boolean
  isWorking?: boolean
  /** What the host says to each undo and preview, in order. */
  answers?: unknown[]
}): void {
  fakeHost.start({
    capabilities: [
      AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY,
      AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY,
      ...(isOlderHost ? [] : [AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY])
    ],
    answer: (method) => (method.startsWith('agentSession.turnUndo') ? answers.shift() : undefined)
  })
  const item = {
    itemId: 'changes',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'turn-changes' as const,
      turnId: 'turn',
      source: 'git-tree' as const,
      files: paths.map((path) => ({ path, status, added: 2, removed: 1 })),
      review: {
        commandRan: false,
        otherWriters: [],
        reverted: [],
        undo: { files: undo },
        ...review
      }
    }
  }
  render(
    <ChatTurnEnvContext.Provider value={isWorking ? workingEnv : env}>
      <ChangesCard item={item} />
    </ChatTurnEnvContext.Provider>
  )
}

const preview = (files: TurnUndoPreviewFile[], previewId: string | null = 'preview-1') => ({
  ok: true,
  previewId,
  files,
  otherWriters: []
})
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const section = (name: string) => within(screen.getByRole('region', { name }))
const proven = (path: string): TurnUndoCardFile => ({ path, state: 'proven' })

describe('a turn’s card where Pi’s edits can be undone', () => {
  it('lists Pi’s edits apart from the rest, with a file both changed in each', async () => {
    show({
      paths: ['src/pi.ts', 'src/both.ts', 'src/other.ts', 'src/unsure.ts'],
      undo: [
        proven('src/pi.ts'),
        { ...proven('src/both.ts'), alsoChanged: true },
        { path: 'src/unsure.ts', state: 'unproven', reason: 'other-writer' }
      ]
    })
    await screen.findByRole('button', { name: 'Undo all' })

    const byPi = section('Edited by Pi')
    expect(byPi.getByText('src/pi.ts')).toBeInTheDocument()
    expect(byPi.getByText('src/both.ts')).toBeInTheDocument()
    expect(byPi.queryByText('src/unsure.ts')).toBeNull()
    const rest = section('Changed during this turn')
    expect(rest.getByText('src/both.ts')).toBeInTheDocument()
    expect(rest.getByText('src/other.ts')).toBeInTheDocument()
    expect(
      rest.getByText('Something else changed the file while Pi was editing it.')
    ).toBeInTheDocument()
    expect(rest.queryByRole('button', { name: /^Undo/ })).toBeNull()
  })

  it('shows what will happen to each file, and undoes only once that is confirmed', async () => {
    show({
      paths: ['src/a.ts', 'src/b.ts'],
      undo: [proven('src/a.ts'), proven('src/b.ts')],
      answers: [
        preview([
          { path: 'src/a.ts', outcome: 'undo', keepsLaterEdits: true },
          { path: 'src/b.ts', outcome: 'left-alone', reason: 'overlap' }
        ]),
        { ok: true, value: { ok: true, files: [{ path: 'src/a.ts', state: 'undone' }] } }
      ]
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText("Undo Pi's edits to 1 of 2 files?")).toBeInTheDocument()
    expect(dialog.getByText('Later changes to it will be kept.')).toBeInTheDocument()
    expect(
      dialog.getByText(
        'Will be left alone. The same or neighboring lines changed again after Pi edited them.'
      )
    ).toBeInTheDocument()
    expect(fakeHost.calls('agentSession.turnUndo')).toHaveLength(0)

    fireEvent.click(dialog.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fakeHost.calls('agentSession.turnUndo')).toMatchObject([
      { turnId: 'turn', previewId: 'preview-1' }
    ])
  })

  it('asks about one file from its own row', async () => {
    show({
      paths: ['src/a.ts', 'src/b.ts'],
      undo: [proven('src/a.ts'), proven('src/b.ts')],
      answers: [preview([{ path: 'src/b.ts', outcome: 'undo' }])]
    })
    fireEvent.click(await screen.findByRole('button', { name: /2 files changed/ }))
    fireEvent.click(button('Undo in src/b.ts'))
    await screen.findByText("Undo Pi's edits to 1 file?")

    expect(fakeHost.calls('agentSession.turnUndoPreview')).toMatchObject([
      { sessionId: 'session', turnId: 'turn', paths: ['src/b.ts'] }
    ])
  })

  it('says nothing was undone and why, and looks again on request', async () => {
    const shown = preview([{ path: 'src/a.ts', outcome: 'undo' }])
    show({
      paths: ['src/a.ts'],
      undo: [proven('src/a.ts')],
      answers: [shown, { ok: true, value: { ok: false, reason: 'changed' } }, shown]
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    const confirm = within(await screen.findByRole('dialog'))
    fireEvent.click(confirm.getByRole('button', { name: 'Undo' }))

    await screen.findByText('Nothing was undone')
    fireEvent.click(button('Check again'))

    await screen.findByText("Undo Pi's edits to 1 file?")
    expect(fakeHost.calls('agentSession.turnUndoPreview')).toHaveLength(2)
  })

  it('offers no confirmation when no file can be undone', async () => {
    show({
      paths: ['src/a.ts'],
      undo: [proven('src/a.ts')],
      answers: [preview([{ path: 'src/a.ts', outcome: 'left-alone', reason: 'missing' }], null)]
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText("Quirky can't undo these edits")).toBeInTheDocument()
    expect(dialog.queryByRole('button', { name: 'Undo' })).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows which files an undo took back and which it left', async () => {
    show({
      paths: ['src/a.ts', 'src/b.ts'],
      undo: [
        { path: 'src/a.ts', state: 'undone' },
        { path: 'src/b.ts', state: 'left-alone', reason: 'overlap' }
      ],
      review: { reverted: ['src/a.ts'] }
    })
    await screen.findByText("Pi's edits are undone in 1 of 2 files.")
    fireEvent.click(button(/2 files changed/))

    expect(screen.getByText('undone')).toBeInTheDocument()
    expect(screen.queryByText('reverted')).toBeNull()
    expect(screen.getByText(/^Not undone\. The same or neighboring lines/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo in src/a.ts' })).toBeNull()
    expect(button('Undo in src/b.ts')).toBeInTheDocument()
  })

  it('waits for a running turn, and says so only where something can still be undone', async () => {
    const waiting = 'Pi is still working. Undo is available when it finishes.'
    const paths = ['src/a.ts', 'src/b.ts', 'src/c.ts']
    show({ paths, undo: paths.map(proven), isWorking: true })

    expect(await screen.findByRole('button', { name: 'Undo all' })).toBeDisabled()
    expect(button('Undo in src/a.ts')).toBeDisabled()
    expect(screen.getByText(waiting)).toBeInTheDocument()

    cleanup()
    show({
      paths: ['src/a.ts'],
      undo: [{ path: 'src/a.ts', state: 'undone' }],
      isWorking: true
    })
    expect(await screen.findByText("Pi's edits to 1 file are undone.")).toBeInTheDocument()
    expect(screen.queryByText(waiting)).toBeNull()
  })

  it('offers no Undo for what was already reverted, and says when that is all of it', async () => {
    const paths = ['src/a.ts', 'src/b.ts', 'src/c.ts']
    const created = { paths, undo: paths.map(proven), status: 'added' as const }
    const all = 'All changes were reverted.'
    show({ ...created, review: { reverted: ['src/a.ts'] } })
    expect(await screen.findByRole('button', { name: 'Undo all' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo in src/a.ts' })).toBeNull()
    expect(screen.queryByText(all)).toBeNull()

    cleanup()
    show({ ...created, review: { reverted: paths } })
    expect(await screen.findByRole('region', { name: 'Edited by Pi' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
    expect(screen.getByText(all)).toBeInTheDocument()

    cleanup()
    const [first, ...rest] = paths
    show({
      ...created,
      undo: [{ path: first!, state: 'undone' }, ...rest.map(proven)],
      review: { reverted: paths }
    })
    expect(await screen.findByText("Pi's edits are undone in 1 of 3 files.")).toBeInTheDocument()
    expect(screen.queryByText(all)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
  })

  it('gives the focus back to the button that was pressed', async () => {
    const files: TurnUndoPreviewFile[] = [{ path: 'src/a.ts', outcome: 'undo' }]
    show({ paths: ['src/a.ts'], undo: [proven('src/a.ts')], answers: [preview(files)] })
    const undo = await screen.findByRole('button', { name: 'Undo' })
    undo.focus()
    fireEvent.click(undo)
    expect(undo).toHaveAttribute('aria-disabled', 'true')
    expect(undo).toHaveFocus()
    fireEvent.click(undo)

    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(undo).toHaveFocus())
    expect(fakeHost.calls('agentSession.turnUndoPreview')).toHaveLength(1)
  })

  it('says why no file of the turn can be undone', async () => {
    show({
      paths: ['src/a.ts'],
      undo: [{ path: 'src/a.ts', state: 'unproven', reason: 'expired' }]
    })
    expect(
      await screen.findByText(
        "Undo isn't available for this turn. The saved versions are gone. Quirky keeps them for a limited time."
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it.each([
    ['an older host', true, {}],
    ['an expired turn', false, { viewOnly: 'expired' as const }]
  ])('stays as it was for %s', async (_name, isOlderHost, review) => {
    show({
      paths: ['src/a.ts'],
      undo: [proven('src/a.ts')],
      review: { reverted: ['src/a.ts'], ...review },
      isOlderHost
    })
    await waitFor(() => expect(button(/1 file changed/)).toBeInTheDocument())
    fireEvent.click(button(/1 file changed/))

    expect(screen.getByText('reverted')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Edited by Pi' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})
