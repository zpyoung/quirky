import { useEffect, useState } from 'react'
import type { Tab, TabGroup } from '../../../src/shared/tab-types'
import type { TerminalTab } from '../../../src/shared/terminal-tab-types'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import type { AppState } from '@/store/types'

export const worktreeId = 'story-shell-worktree'
export const primaryGroupId = 'story-shell-primary'
export const secondaryGroupId = 'story-shell-secondary'

type ApiOverrides = Partial<{ [Key in keyof Window['api']]: Partial<Window['api'][Key]> }>
type FixtureTerminal = TerminalTab & { unifiedTabId: string }

export function useShellFixture(
  initialize: () => Partial<AppState>,
  installApi?: () => () => void
): boolean {
  const [fixture] = useState(() => ({ initialize, installApi }))
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const values = fixture.initialize()
    const original = useAppStore.getState()
    const keys = Object.keys(values)
    const previous = Object.fromEntries(
      Object.entries(original).filter(([key]) => keys.includes(key))
    )
    const restoreApi = fixture.installApi?.()
    useAppStore.setState(values)
    setReady(true)
    return () => {
      useAppStore.setState(previous)
      restoreApi?.()
    }
  }, [fixture])
  return ready
}

export function installShellApi(overrides: ApiOverrides): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, 'api')
  const original = window.api
  const sections = Object.entries(overrides).map(([key, value]) => [
    key,
    { ...Reflect.get(original ?? {}, key), ...value }
  ])
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ...original, ...Object.fromEntries(sections) }
  })
  return () => {
    if (previous) {
      Object.defineProperty(window, 'api', previous)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

export function makeTerminal(index: number, title: string): FixtureTerminal {
  return {
    id: `shell-terminal-${index}`,
    unifiedTabId: `shell-tab-${index}`,
    ptyId: null,
    worktreeId,
    title,
    customTitle: null,
    color: null,
    sortOrder: index,
    createdAt: index
  }
}

export function makeUnifiedTerminal(terminal: FixtureTerminal, groupId = primaryGroupId): Tab {
  return {
    id: terminal.unifiedTabId,
    entityId: terminal.id,
    groupId,
    worktreeId,
    contentType: 'terminal',
    label: terminal.title,
    customLabel: null,
    color: null,
    sortOrder: terminal.sortOrder,
    createdAt: terminal.createdAt
  }
}

export function makeGroup(id: string, tabs: Tab[]): TabGroup {
  const tabOrder = tabs.map((tab) => tab.id)
  return {
    id,
    worktreeId,
    tabOrder,
    activeTabId: tabOrder[0] ?? null,
    recentTabIds: tabOrder.toReversed()
  }
}

export function makeEditor(name: string, isDirty = false): OpenFile & { tabId: string } {
  return {
    id: `/storybook/${name}`,
    tabId: `shell-editor-${name}`,
    filePath: `/storybook/${name}`,
    relativePath: name,
    worktreeId,
    language: 'markdown',
    isDirty,
    mode: 'edit'
  }
}
