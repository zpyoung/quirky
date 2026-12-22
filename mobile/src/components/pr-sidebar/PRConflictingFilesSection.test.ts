import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../../test-support/mounted-react'
import type { PRInfo } from '../../../../src/shared/github/pull-request-types'
import { PRConflictingFilesSection } from './PRConflictingFilesSection'
import { buildMergeabilityRefreshCommands } from './pr-conflict-presentation'

const clipboard = vi.hoisted(() => ({ writeText: vi.fn() }))

vi.mock('../../platform/clipboard', () => ({ useClipboardWriter: () => clipboard }))

vi.mock('./PRSection', () => ({
  PRSection: ({ children }: { children: unknown }) => children
}))

// The only path that copies: CONFLICTING on the host, no file list, and a clean local merge.
const PR: Pick<PRInfo, 'mergeable' | 'conflictSummary'> = {
  mergeable: 'CONFLICTING',
  conflictSummary: {
    files: [],
    localMergeState: 'clean',
    commitsBehind: 2,
    baseCommit: 'abc1234',
    baseRef: 'main'
  }
}

const COMMANDS = buildMergeabilityRefreshCommands()

function press(tree: ReactTestRenderer): Promise<void> {
  const control = tree.root
    .findAll((node) => node.props.accessibilityLabel === 'Copy mergeability refresh commands')
    .at(0)
  if (!control) {
    throw new Error('the copy control is not rendered')
  }
  return act(async () => control.props.onPress())
}

function labels(tree: ReactTestRenderer): string[] {
  return tree.root
    .findAll((node) => typeof node.props.children === 'string')
    .flatMap((node) => (typeof node.props.children === 'string' ? [node.props.children] : []))
}

describe('copying the mergeability refresh commands', () => {
  beforeEach(() => {
    clipboard.writeText.mockReset().mockResolvedValue(undefined)
  })

  const render = () => mountTreeAsync(createElement(PRConflictingFilesSection, { pr: PR }))

  it('says it copied when the pasteboard took the commands', async () => {
    const rendered = await render()
    await press(rendered)
    expect(clipboard.writeText).toHaveBeenCalledWith(COMMANDS)
    expect(labels(rendered)).toContain('Copied')
  })

  it('says it failed instead of saying nothing at all', async () => {
    // Inside the page the seam rejects when the route was not granted the verb.
    clipboard.writeText.mockRejectedValue(new Error('the clipboard did not accept this text'))
    const rendered = await render()
    await press(rendered)
    expect(labels(rendered)).toContain('Failed to copy text')
    expect(labels(rendered)).not.toContain('Copied')
  })
})
