import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { TurnChangesFile } from '../../../src/shared/agent-session-journal-v1-items'
import { projectStructuredItemToNativeChat } from '../../../src/shared/structured-agent-session-projection'
import type { TurnChangesReview } from '../../../src/shared/turn-changes-review'
import { AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import type { TurnUndoCaller } from '../../../src/shared/turn-undo-caller'
import {
  AGENT_SESSION_CHECKLIST_CAPABILITY,
  verificationChecklistBody
} from '../../../src/shared/verification-checklist'
import { STALE_PASS_CHECKLIST } from '../../../src/shared/verification-checklist.test-fixture'
import { HostStatusGatesContext } from '../components/host-protocol-gates-context'
import type { RpcClient } from '../transport/rpc-client'
import type { HostStatusGates } from '../transport/host-status-gates'
import { setMobileUiLocale } from '../i18n/mobile-i18n'
import { mountTree } from '../test-support/mounted-react'
import { decisionHost } from './decisions/decision-card.test-fixture'
import { MobileDecisionHostContext } from './decisions/mobile-decision-host-context'
import { hostNodes, press, textIn } from './mobile-native-chat-message-row.test-fixture'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { selectMobileTurnChanges } from './mobile-native-chat-turn-changes'

vi.mock('../components/BottomDrawer', () => ({ BottomDrawer: 'BottomDrawer' }))
vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('./MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))
vi.mock('./MobileNativeChatToolRun', () => ({ ToolRun: 'ToolRun' }))

import { MobileNativeChatMessage } from './MobileNativeChatMessage'

const REVIEW: TurnChangesReview = { commandRan: false, otherWriters: [], reverted: [] }

function modified(path: string, added = 1, removed = 1): TurnChangesFile {
  return { path, status: 'modified', added, removed }
}

const GATES: HostStatusGates = {
  hostCapabilities: [],
  floatingWorkspaceEnabled: false,
  desktopAppVersion: null,
  compatVerdict: { kind: 'ok' },
  hostProtocolWindow: { protocolVersion: undefined, minCompatibleMobileVersion: undefined },
  statusPending: false,
  statusReadable: true
}

function card(
  files: TurnChangesFile[],
  review: Partial<TurnChangesReview> = {},
  gates: HostStatusGates | null = null,
  turnUndo: TurnUndoCaller | null = null,
  isWorking = false
) {
  const item: AgentJournalRenderItem = {
    itemId: 'changes-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'turn-changes',
      turnId: 't',
      source: 'git-tree',
      files,
      review: { ...REVIEW, ...review }
    }
  }
  const message = projectStructuredItemToNativeChat(item)!
  return createElement(
    HostStatusGatesContext.Provider,
    { value: gates },
    createElement(
      MobileDecisionHostContext.Provider,
      { value: { ...decisionHost().connected, turnUndo, isWorking } },
      createElement(MobileNativeChatMessage, {
        message,
        turnChanges: selectMobileTurnChanges([item]).get(message.id)
      })
    )
  )
}

const draw = (...shown: Parameters<typeof card>) => mountTree(card(...shown))

function words(renderer: ReactTestRenderer): string[] {
  return textIn(renderer.root).filter((text) => text !== '')
}

function fileLabels(renderer: ReactTestRenderer): string[] {
  return hostNodes(renderer.root, 'View').flatMap((view) =>
    view.props.accessible === true ? [String(view.props.accessibilityLabel)] : []
  )
}

describe('the phone card for a turn that can be reviewed', () => {
  afterEach(() => {
    act(() => setMobileUiLocale('en'))
  })

  it('lists each file with what happened to it, in place of the text line', () => {
    const renderer = draw([
      modified('pnpm-lock.yaml', 31, 8),
      { path: 'scripts/tmp-check.mjs', status: 'added', added: 3, removed: 0 },
      { path: 'old.ts', status: 'deleted', added: 0, removed: 9 },
      { path: 'src/next.ts', oldPath: 'src/previous.ts', status: 'renamed' }
    ])
    expect(words(renderer)).toEqual([
      'Changed during this turn',
      'pnpm-lock.yaml',
      '+31 -8',
      'scripts/tmp-check.mjs',
      'new file',
      'old.ts',
      'deleted',
      'src/next.ts',
      'renamed',
      'Review these on your Mac.'
    ])
  })

  it('says when the computer’s Quirky is too old to check the changes', () => {
    const older = 'This host’s Quirky is older and can’t check these changes.'
    const drawn = (gates: HostStatusGates) => words(draw([modified('a.ts')], {}, gates))
    expect(drawn(GATES)).toContain(older)
    expect(
      drawn({ ...GATES, hostCapabilities: [AGENT_SESSION_CHECKLIST_CAPABILITY] })
    ).not.toContain(older)
    // Nobody answered yet, which says nothing about the host.
    expect(drawn({ ...GATES, statusReadable: false })).not.toContain(older)
  })

  it('says that changes without any checklist weren’t judged, under the newest alone', () => {
    const gates = { ...GATES, hostCapabilities: [AGENT_SESSION_CHECKLIST_CAPABILITY] }
    const drawn = words(draw([modified('a.ts')], {}, gates))
    expect(drawn.at(-1)).toMatch(/^No verdict: Quirky hasn’t judged these changes\./)

    const changes = (
      itemId: string,
      review: Partial<TurnChangesReview> = {}
    ): AgentJournalRenderItem => ({
      itemId,
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'turn-changes',
        turnId: itemId,
        source: 'git-tree',
        files: [modified('a.ts')],
        review: { ...REVIEW, ...review }
      }
    })
    const checklist: AgentJournalRenderItem = {
      ...changes('checks'),
      body: verificationChecklistBody(STALE_PASS_CHECKLIST)
    }
    const unchecked = (...items: AgentJournalRenderItem[]) =>
      [...selectMobileTurnChanges(items)].flatMap(([id, each]) => (each.unchecked ? [id] : []))
    expect(unchecked(changes('one'), changes('two'))).toEqual(['two'])
    expect(unchecked(changes('one'), checklist, changes('two'))).toEqual([])
    // No check judges a file that git ignores.
    expect(unchecked(changes('ignored', { unlisted: true }))).toEqual([])
  })

  it('reads each file to a screen reader as one line with its counts in words', () => {
    const renderer = draw([
      modified('src/retry.ts', 4, 2),
      { path: 'a.bin', status: 'modified' },
      { path: 'new.ts', status: 'added' }
    ])
    expect(fileLabels(renderer)).toEqual([
      'src/retry.ts, 4 lines added, 2 removed',
      'a.bin',
      'new.ts, new file'
    ])
  })

  it('shows four files until the reader asks for the rest', () => {
    const renderer = draw(['a', 'b', 'c', 'd', 'e', 'f'].map((name) => modified(`${name}.ts`)))
    expect(words(renderer)).toContain('d.ts')
    expect(words(renderer)).not.toContain('e.ts')
    const showAll = hostNodes(renderer.root, 'Pressable').find(
      (node) => node.props.accessibilityLabel === 'Show all 6 files'
    )!
    expect(textIn(showAll)).toEqual(['Show all 6'])
    press(showAll)
    expect(words(renderer)).toContain('f.ts')
    expect(words(renderer)).not.toContain('Show all 6')
  })

  it('offers no Show all for four files', () => {
    const renderer = draw(['a', 'b', 'c', 'd'].map((name) => modified(`${name}.ts`)))
    expect(words(renderer).some((text) => text.startsWith('Show all'))).toBe(false)
  })

  it('marks a file the host records as reverted whole', () => {
    const renderer = draw(
      [{ path: 'scripts/tmp-check.mjs', status: 'added' }, modified('src/kept.ts', 2, 1)],
      { reverted: ['scripts/tmp-check.mjs', '0123456789abcdef'] }
    )
    expect(words(renderer)).toEqual([
      'Changed during this turn',
      'scripts/tmp-check.mjs',
      'reverted',
      'src/kept.ts',
      '+2 -1',
      'Review these on your Mac.'
    ])
  })

  it('says an expired turn’s changes are gone, and sends no one to the Mac for them', () => {
    const renderer = draw([modified('src/retry.ts', 4, 2), modified('a.ts')], {
      viewOnly: 'expired',
      reverted: ['a.ts']
    })
    expect(words(renderer)).toEqual([
      'Changed during this turn',
      'src/retry.ts',
      '+4 -2',
      'a.ts',
      'reverted',
      'These changes are no longer available. Quirky keeps them for a limited time.'
    ])
  })

  it('admits it cannot list what a command changed outside Git, even with no files', () => {
    // GATES is an older host, which has no files to check here.
    const renderer = draw([], { viewOnly: 'not-git', commandRan: true }, GATES)
    expect(words(renderer)).toEqual([
      'Changed during this turn',
      "Quirky can't list what the command changed."
    ])
  })

  it.each([
    ['no command ran', { viewOnly: 'not-git' as const, commandRan: false }],
    ['the folder is in Git', { commandRan: true }]
  ])('says nothing about a command when %s', (_name, review) => {
    const renderer = draw([modified('a.ts')], review)
    expect(words(renderer)).not.toContain("Quirky can't list what the command changed.")
  })

  it('has behavior compared, but not for files that git ignores', async () => {
    const asked = async (review: Partial<TurnChangesReview>): Promise<number> => {
      const sendRequest = vi.fn(async () => ({ id: '1', ok: true, result: null }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader calls only sendRequest; the rest of RpcClient is connection lifecycle it never touches.
      const client = { sendRequest } as unknown as RpcClient
      mountTree(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'session-1', turnBehavior: true } },
          card([modified('a.ts')], review)
        )
      )
      await act(async () => {})
      return sendRequest.mock.calls.length
    }
    expect(await asked({ unlisted: true })).toBe(0)
    expect(await asked({})).toBe(1)
  })

  it('draws in the phone language', () => {
    setMobileUiLocale('fr')
    const renderer = draw([{ path: 'a.ts', status: 'added' }])
    expect(words(renderer)).toContain('Modifié pendant ce tour')
    expect(words(renderer)).toContain('nouveau fichier')
  })
})

const UNDO_GATES: HostStatusGates = {
  ...GATES,
  hostCapabilities: [AGENT_SESSION_CHECKLIST_CAPABILITY, AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY]
}

/** A computer that answers an undo of `a.ts` as `reply` says. */
function undoingHost(reply: Awaited<ReturnType<TurnUndoCaller['undo']>>) {
  const presses: { turnId: string; previewId: string; operationId: string }[] = []
  const caller: TurnUndoCaller = {
    preview: async () => ({
      ok: true,
      previewId: 'preview-1',
      files: [
        { path: 'a.ts', outcome: 'undo' },
        { path: 'b.ts', outcome: 'left-alone', reason: 'overlap' }
      ],
      otherWriters: []
    }),
    undo: async (turnId, pressed) => {
      presses.push({ turnId, ...pressed })
      return reply
    },
    newOperationId: () => `operation-${presses.length + 1}`
  }
  return { caller, presses }
}

async function pressNamed(renderer: ReactTestRenderer, name: string): Promise<void> {
  const target = hostNodes(renderer.root, 'Pressable').findLast(
    (node) => textIn(node).join('') === name
  )
  await act(async () => press(target!))
}

describe('undoing Pi’s edits from the phone', () => {
  const FILES = [modified('a.ts'), modified('b.ts'), modified('other.ts')]
  const review: Partial<TurnChangesReview> = {
    undo: {
      files: [
        { path: 'a.ts', state: 'proven' },
        { path: 'b.ts', state: 'proven' }
      ]
    }
  }

  it('asks once with what will happen to each file, then sends one undo', async () => {
    const { caller, presses } = undoingHost({ ok: true, files: [] })
    const renderer = draw(FILES, review, UNDO_GATES, caller)
    expect(words(renderer).slice(0, 2)).toEqual(['Edited by Pi', 'Undo'])

    await pressNamed(renderer, 'Undo')
    expect(words(renderer)).toContain("Undo Pi's edits to 1 of 2 files?")
    expect(words(renderer).join('\n')).toContain('b.ts\nWill be left alone.')
    expect(presses).toEqual([])

    await pressNamed(renderer, 'Undo')
    expect(presses).toEqual([{ turnId: 't', previewId: 'preview-1', operationId: 'operation-1' }])
    expect(words(renderer)).not.toContain("Undo Pi's edits to 1 of 2 files?")
  })

  it('asks again about a lost answer under the same operation', async () => {
    const { caller, presses } = undoingHost({ ok: false, reason: 'unconfirmed' })
    const renderer = draw(FILES, review, UNDO_GATES, caller)
    await pressNamed(renderer, 'Undo')
    await pressNamed(renderer, 'Undo')
    expect(words(renderer)).toContain("Quirky can't tell what was undone")

    await pressNamed(renderer, 'Check again')

    expect(presses).toHaveLength(2)
    expect(presses[1]).toEqual(presses[0])
  })

  it('can’t be pressed while the computer is away, and says so', () => {
    const renderer = draw(FILES, review, UNDO_GATES)
    const undo = hostNodes(renderer.root, 'Pressable').find((node) => textIn(node).includes('Undo'))
    expect(undo?.props.disabled).toBe(true)
    expect(words(renderer)).toContain('Your Mac is offline. Undo is available when it reconnects.')
  })

  it('can’t be pressed while Pi works, and says so', () => {
    const { caller } = undoingHost({ ok: true, files: [] })
    const renderer = draw(FILES, review, UNDO_GATES, caller, true)
    const undo = hostNodes(renderer.root, 'Pressable').find((node) => textIn(node).includes('Undo'))
    expect(undo?.props.disabled).toBe(true)
    expect(words(renderer)).toContain('Pi is still working. Undo is available when it finishes.')
  })

  it('shows what an undo did and offers nothing more once all of it is undone', () => {
    const { caller } = undoingHost({ ok: true, files: [] })
    const undone: Partial<TurnChangesReview> = {
      reverted: ['a.ts'],
      undo: { files: [{ path: 'a.ts', state: 'undone' }] }
    }
    const renderer = draw([modified('a.ts')], undone, UNDO_GATES, caller)
    expect(words(renderer)).toEqual([
      'Edited by Pi',
      'a.ts',
      'undone',
      "Pi's edits to 1 file are undone.",
      'No verdict: Quirky hasn’t judged these changes. It judges a turn when the folder lists checks under checks: in quirky.yaml.'
    ])
  })

  it('marks a file of Pi’s that was reverted on the desktop, and offers no Undo for it', () => {
    const { caller } = undoingHost({ ok: true, files: [] })
    const created: TurnChangesFile = { path: 'a.ts', status: 'added' }
    const reverted: Partial<TurnChangesReview> = {
      reverted: ['a.ts'],
      undo: { files: [{ path: 'a.ts', state: 'proven' }] }
    }
    const renderer = draw([created], reverted, UNDO_GATES, caller)
    expect(words(renderer).slice(0, 3)).toEqual(['Edited by Pi', 'a.ts', 'reverted'])
    expect(words(renderer)).not.toContain('Undo')
  })

  it('says why nothing was undone when the computer went away before the press', async () => {
    const { caller, presses } = undoingHost({ ok: true, files: [] })
    const renderer = draw(FILES, review, UNDO_GATES, caller)
    await pressNamed(renderer, 'Undo')
    act(() => renderer.update(card(FILES, review, UNDO_GATES, null)))
    await pressNamed(renderer, 'Undo')

    expect(presses).toEqual([])
    expect(words(renderer)).toContain('Nothing was undone')
    await pressNamed(renderer, 'Close')
    expect(words(renderer)).not.toContain('Nothing was undone')
  })

  it('keeps the one list, without Undo, for a computer with an older Quirky', () => {
    const { caller } = undoingHost({ ok: true, files: [] })
    const drawn = words(draw(FILES, review, GATES, caller))
    expect(drawn[0]).toBe('Changed during this turn')
    expect(drawn).not.toContain('Undo')
  })
})
