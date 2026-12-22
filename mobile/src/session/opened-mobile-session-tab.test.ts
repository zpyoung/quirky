import { describe, expect, it } from 'vitest'
import {
  activateOpenedSourceControlDiffTab,
  findOpenedMobileSessionTab,
  shouldActivateOpenedMobileSessionTab,
  type OpenedMobileSessionTabCandidate
} from './opened-mobile-session-tab'

describe('findOpenedMobileSessionTab', () => {
  const file = (id: string, relativePath: string, mode?: string) => ({
    type: 'file',
    id,
    relativePath,
    ...(mode ? { mode } : {})
  })

  it.each<[string, OpenedMobileSessionTabCandidate[], string, string | null]>([
    [
      'matches a file tab by relative path',
      [{ type: 'terminal', id: 'term' }, file('file-1', 'src/app.ts')],
      'src/app.ts',
      'file-1'
    ],
    [
      'matches a markdown tab by relative path',
      [file('file-1', 'src/app.ts'), { type: 'markdown', id: 'md-1', relativePath: 'README.md' }],
      'README.md',
      'md-1'
    ],
    [
      'ignores non-openable tabs even if they carry path-shaped data',
      [
        { type: 'browser', id: 'browser-1', relativePath: 'README.md' },
        { type: 'terminal', id: 'term-1', relativePath: 'README.md' }
      ],
      'README.md',
      null
    ],
    [
      'matches future file-like tab types that carry a relative path',
      [{ type: 'image', id: 'image-1', relativePath: 'assets/logo.png' }],
      'assets/logo.png',
      'image-1'
    ],
    [
      'matches a diff tab opened from mobile source control',
      [{ type: 'terminal', id: 'term' }, file('diff-1', 'src/app.ts', 'diff')],
      'src/app.ts',
      'diff-1'
    ],
    [
      'skips diff tabs when an edit tab has the same relative path',
      [file('diff-1', 'src/app.ts', 'diff'), file('edit-1', 'src/app.ts', 'edit')],
      'src/app.ts',
      'edit-1'
    ]
  ])('%s', (_name, tabs, path, expected) => {
    expect(findOpenedMobileSessionTab(tabs, path)?.id ?? null).toBe(expected)
  })

  it('can prefer a diff tab when source control just opened one', () => {
    const tabs = [
      { type: 'markdown', id: 'edit-1', relativePath: 'README.md' },
      file('diff-1', 'README.md', 'diff')
    ]

    expect(findOpenedMobileSessionTab(tabs, 'README.md', { preferMode: 'diff' })?.id).toBe('diff-1')
  })
})

describe('activateOpenedSourceControlDiffTab', () => {
  const diffTab = { type: 'file', id: 'diff-1', mode: 'diff', relativePath: 'src/app.ts' }

  function createSourceControlHarness() {
    let tabs: OpenedMobileSessionTabCandidate[] = []
    let activeTabId: string | null = 'terminal-1'
    let activated = false
    const activationSeq = 1
    let latestActivationSeq = 1
    const switched: string[] = []
    return {
      setTabs(nextTabs: OpenedMobileSessionTabCandidate[]) {
        tabs = nextTabs
      },
      setActiveTabId(id: string | null) {
        activeTabId = id
      },
      markActivated() {
        activated = true
      },
      supersedeActivation() {
        latestActivationSeq += 1
      },
      options(fetchSessionTabs: () => Promise<void>) {
        return {
          relativePath: 'src/app.ts',
          activeTabIdAtTap: 'terminal-1' as string | null,
          fetchSessionTabs,
          getTabs: () => tabs,
          getActiveTabId: () => activeTabId,
          getActivationState: () => ({ activated, activationSeq, latestActivationSeq }),
          switchSessionTab: (tab: OpenedMobileSessionTabCandidate) => {
            activeTabId = tab.id
            switched.push(tab.id)
          }
        }
      },
      switched
    }
  }

  type Harness = ReturnType<typeof createSourceControlHarness>
  const editTab = { type: 'markdown', id: 'edit-1', relativePath: 'src/app.ts' }

  it.each<[string, (harness: Harness) => void, boolean, string[]]>([
    [
      'refreshes tabs and switches to the opened diff tab',
      (harness) => harness.setTabs([diffTab]),
      true,
      ['diff-1']
    ],
    [
      'prefers the opened diff over an existing edit tab for the same path',
      (harness) => harness.setTabs([editTab, diffTab]),
      true,
      ['diff-1']
    ],
    [
      'settles without switching when the snapshot already made the diff active',
      (harness) => {
        harness.setTabs([diffTab])
        harness.setActiveTabId('diff-1')
      },
      true,
      []
    ],
    [
      'does not steal focus when the user moved to a different tab after the tap',
      (harness) => {
        harness.setTabs([diffTab])
        harness.setActiveTabId('terminal-2')
      },
      false,
      []
    ],
    [
      'does not switch when a newer tap supersedes this attempt during refresh',
      (harness) => {
        harness.setTabs([diffTab])
        harness.supersedeActivation()
      },
      false,
      []
    ]
  ])('%s', async (_name, refresh, expected, switched) => {
    const harness = createSourceControlHarness()

    const settled = await activateOpenedSourceControlDiffTab(
      harness.options(async () => refresh(harness))
    )

    expect(settled).toBe(expected)
    expect(harness.switched).toEqual(switched)
  })

  it('stops retrying after an earlier attempt already activated the tab', async () => {
    const harness = createSourceControlHarness()
    harness.markActivated()

    const settled = await activateOpenedSourceControlDiffTab(
      harness.options(async () => harness.setTabs([diffTab]))
    )

    expect(settled).toBe(false)
    expect(harness.switched).toEqual([])
  })
})

describe('shouldActivateOpenedMobileSessionTab', () => {
  const currentTerminalState = {
    activated: false,
    activationSeq: 2,
    latestActivationSeq: 2,
    sourceTerminalHandle: 'pty-1',
    activeTerminalHandle: 'pty-1',
    activeTabType: 'terminal'
  }

  it.each<[string, Partial<Parameters<typeof shouldActivateOpenedMobileSessionTab>[0]>, boolean]>([
    ['allows the latest tap while the source terminal is still active', {}, true],
    ['stops later retries after the first successful activation', { activated: true }, false],
    ['prevents an older tap from stealing focus from a newer tap', { activationSeq: 1 }, false],
    [
      'does not activate after the user leaves the source terminal',
      { activeTabType: 'file', activeTerminalHandle: null },
      false
    ],
    [
      'allows a structured agent-session tab to anchor chat file activation',
      {
        sourceTerminalHandle: null,
        activeTerminalHandle: null,
        sourceSessionTabId: 'agent-tab-1',
        activeSessionTabId: 'agent-tab-1',
        activeTabType: 'agent-session'
      },
      true
    ]
  ])('%s', (_name, overrides, expected) => {
    expect(shouldActivateOpenedMobileSessionTab({ ...currentTerminalState, ...overrides })).toBe(
      expected
    )
  })
})
