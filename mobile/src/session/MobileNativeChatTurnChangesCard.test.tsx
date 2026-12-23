import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { TurnChangesFile } from '../../../src/shared/agent-session-journal-v1-items'
import { projectStructuredItemToNativeChat } from '../../../src/shared/structured-agent-session-projection'
import type { TurnChangesReview } from '../../../src/shared/turn-changes-review'
import { setMobileUiLocale } from '../i18n/mobile-i18n'
import { mountTree } from '../test-support/mounted-react'
import { hostNodes, press, textIn } from './mobile-native-chat-message-row.test-fixture'
import { selectMobileTurnChanges } from './mobile-native-chat-turn-changes'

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

function draw(files: TurnChangesFile[], review: Partial<TurnChangesReview> = {}) {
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
  return mountTree(
    createElement(MobileNativeChatMessage, {
      message,
      turnChanges: selectMobileTurnChanges([item]).get(message.id)
    })
  )
}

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
    const renderer = draw([], { viewOnly: 'not-git', commandRan: true })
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

  it('draws in the phone language', () => {
    setMobileUiLocale('fr')
    const renderer = draw([{ path: 'a.ts', status: 'added' }])
    expect(words(renderer)).toContain('Modifié pendant ce tour')
    expect(words(renderer)).toContain('nouveau fichier')
  })
})
